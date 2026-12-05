package tests

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"strings"
	"testing"

	"github.com/wedeliver01/business-os/services/api/internal/testkit"
)

type invoice struct {
	ID             string `json:"id"`
	Number         string `json:"number"`
	Status         string `json:"status"`
	SubtotalCents  int64  `json:"subtotal_cents"`
	TaxCents       int64  `json:"tax_cents"`
	TotalCents     int64  `json:"total_cents"`
	BalanceCents   int64  `json:"balance_cents"`
	JournalEntryID string `json:"journal_entry_id"`
}

type idOnly struct {
	ID string `json:"id"`
}

func balance(t *testing.T, c *testkit.Client, accountID string) int64 {
	t.Helper()
	var l struct {
		ClosingCents int64 `json:"closing_balance_cents"`
	}
	c.Must(200, "GET", c.B("/ledger?account_id="+accountID), nil, &l)
	return l.ClosingCents
}

func customer(t *testing.T, c *testkit.Client, name string) string {
	t.Helper()
	var x idOnly
	c.Must(201, "POST", c.B("/customers"), map[string]any{"name": name, "payment_terms_days": 30}, &x)
	return x.ID
}

func supplier(t *testing.T, c *testkit.Client, name string) string {
	t.Helper()
	var x idOnly
	c.Must(201, "POST", c.B("/suppliers"), map[string]any{"name": name}, &x)
	return x.ID
}

// TestInvoiceVATAndPayments covers VAT per line with discounts, gap-free numbering on issue,
// partial payment, overpayment refusal and the void guard on paid invoices.
func TestInvoiceVATAndPayments(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Sales Co", true)
	cust := customer(t, c, "Acme Holdings")
	sales, ar, vatOut := c.Account("4000"), c.Account("1100"), c.Account("2200")

	var draft invoice
	c.Must(201, "POST", c.B("/invoices"), map[string]any{"customer_id": cust, "issue_date": "2026-02-01", "lines": []map[string]any{
		{"description": "Consulting", "quantity": "2", "unit_price_cents": 100000, "account_id": sales},
		{"description": "Travel", "quantity": "1", "unit_price_cents": 33333, "discount_bp": 1000, "account_id": sales},
	}}, &draft)
	if !strings.HasPrefix(draft.Number, "DRAFT-") || draft.Status != "draft" {
		t.Fatalf("draft: %+v", draft)
	}
	// 2 x 1000.00 = 2000.00 + VAT 300.00; 333.33 less 10% = 300.00 (299.997 rounds) + VAT 45.00.
	if draft.SubtotalCents != 230000 || draft.TaxCents != 34500 || draft.TotalCents != 264500 {
		t.Fatalf("totals: %+v", draft)
	}
	if balance(t, c, ar) != 0 {
		t.Fatal("a draft must not post")
	}

	// A deleted draft does not consume a number.
	var throwaway invoice
	c.Must(201, "POST", c.B("/invoices"), map[string]any{"customer_id": cust, "issue_date": "2026-02-01", "lines": []map[string]any{
		{"description": "x", "quantity": "1", "unit_price_cents": 100, "account_id": sales}}}, &throwaway)
	c.Must(204, "DELETE", c.B("/invoices/"+throwaway.ID), nil, nil)

	var inv invoice
	c.Must(200, "POST", c.B("/invoices/"+draft.ID+"/issue"), nil, &inv)
	if inv.Number != "INV-000001" || inv.Status != "issued" || inv.BalanceCents != 264500 {
		t.Fatalf("issued: %+v", inv)
	}
	if ar1, s1, v1 := balance(t, c, ar), balance(t, c, sales), balance(t, c, vatOut); ar1 != 264500 || s1 != -230000 || v1 != -34500 {
		t.Fatalf("ledger after issue: AR %d sales %d VAT %d", ar1, s1, v1)
	}
	c.Must(409, "PUT", c.B("/invoices/"+inv.ID), map[string]any{"customer_id": cust, "issue_date": "2026-02-01", "lines": []map[string]any{}}, nil)

	var bank struct {
		ID              string `json:"id"`
		LedgerAccountID string `json:"ledger_account_id"`
	}
	c.Must(201, "POST", c.B("/bank-accounts"), map[string]any{"name": "Business cheque", "bank_name": "FNB", "account_number_last4": "62001234"}, &bank)

	pay := func(amount int64) (int, apiErr) {
		var e apiErr
		s := c.Do("POST", c.B("/payments"), map[string]any{"direction": "received", "payment_date": "2026-02-10", "bank_account_id": bank.ID,
			"customer_id": cust, "amount_cents": amount, "allocations": []map[string]any{{"invoice_id": inv.ID, "amount_cents": amount}}}, &e)
		return s, e
	}
	if s, _ := pay(100000); s != 201 {
		t.Fatalf("part payment: %d", s)
	}
	c.Must(200, "GET", c.B("/invoices/"+inv.ID), nil, &inv)
	if inv.Status != "partially_paid" || inv.BalanceCents != 164500 {
		t.Fatalf("after part payment: %+v", inv)
	}
	if s, e := pay(200000); s != 422 {
		t.Fatalf("overpayment accepted: %d %+v", s, e)
	}
	if s, _ := pay(164500); s != 201 {
		t.Fatal("final payment refused")
	}
	c.Must(200, "GET", c.B("/invoices/"+inv.ID), nil, &inv)
	if inv.Status != "paid" || inv.BalanceCents != 0 {
		t.Fatalf("after full payment: %+v", inv)
	}
	if balance(t, c, ar) != 0 || balance(t, c, bank.LedgerAccountID) != 264500 {
		t.Fatal("AR must clear to the bank")
	}
	var e apiErr
	if s := c.Do("POST", c.B("/invoices/"+inv.ID+"/void"), map[string]any{"reason": "wrong", "date": "2026-02-11"}, &e); s != 409 {
		t.Fatalf("paid invoice voided: %d", s)
	}

	// Void an unpaid invoice: reversed in the ledger, original entry kept.
	var inv2 invoice
	c.Must(201, "POST", c.B("/invoices"), map[string]any{"customer_id": cust, "issue_date": "2026-02-05", "issue": true, "lines": []map[string]any{
		{"description": "Retainer", "quantity": "1", "unit_price_cents": 50000, "account_id": sales}}}, &inv2)
	if inv2.Number != "INV-000002" {
		t.Fatalf("numbering has a gap: %s", inv2.Number)
	}
	c.Must(200, "POST", c.B("/invoices/"+inv2.ID+"/void"), map[string]any{"reason": "cancelled", "date": "2026-02-06"}, &inv2)
	if inv2.Status != "void" || balance(t, c, ar) != 0 || balance(t, c, sales) != -230000 {
		t.Fatalf("void did not reverse: %+v", inv2)
	}
	var orig entry
	c.Must(200, "GET", c.B("/journal-entries/"+inv2.JournalEntryID), nil, &orig)
	if orig.ReversedByEntryID == nil || orig.TotalCents != 57500 {
		t.Fatalf("original invoice entry must be kept and linked: %+v", orig)
	}
}

// TestBillDuplicatesAndVATInput checks VAT input on bills, duplicate supplier references and
// that a voided bill frees its reference.
func TestBillDuplicatesAndVATInput(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Buyer Co", true)
	sup := supplier(t, c, "Office Depot")
	stationery, ap, vatIn := c.Account("6450"), c.Account("2000"), c.Account("2210")

	bill := map[string]any{"supplier_id": sup, "supplier_reference": "TAX-778", "bill_date": "2026-03-02", "prices_include_tax": true, "post": true,
		"lines": []map[string]any{{"description": "Paper", "quantity": "10", "unit_price_cents": 11500, "account_id": stationery}}}
	var b struct {
		ID, Number, Status string
		TotalCents         int64 `json:"total_cents"`
		TaxCents           int64 `json:"tax_cents"`
	}
	c.Must(201, "POST", c.B("/bills"), bill, &b)
	if b.Number != "BILL-000001" || b.TotalCents != 115000 || b.TaxCents != 15000 {
		t.Fatalf("bill: %+v", b)
	}
	if balance(t, c, ap) != -115000 || balance(t, c, vatIn) != 15000 || balance(t, c, stationery) != 100000 {
		t.Fatal("bill posting wrong")
	}
	var e apiErr
	if s := c.Do("POST", c.B("/bills"), bill, &e); s != 409 {
		t.Fatalf("duplicate supplier reference accepted: %d %+v", s, e)
	}
	c.Must(200, "POST", c.B("/bills/"+b.ID+"/void"), map[string]any{"reason": "captured twice", "date": "2026-03-03"}, nil)
	if balance(t, c, ap) != 0 || balance(t, c, vatIn) != 0 {
		t.Fatal("void must reverse the bill")
	}
	c.Must(201, "POST", c.B("/bills"), bill, nil)
}

func upload(t *testing.T, c *testkit.Client, path string, fields map[string]string, filename string, data []byte, out any) int {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for k, v := range fields {
		_ = mw.WriteField(k, v)
	}
	fw, _ := mw.CreateFormFile("file", filename)
	_, _ = fw.Write(data)
	_ = mw.Close()
	req, _ := http.NewRequest("POST", c.URL(path), &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	status, body := c.Raw(req)
	if out != nil {
		if err := json.Unmarshal(body, out); err != nil {
			t.Fatalf("%s: %d %s", path, status, body)
		}
	}
	return status
}

type bankTxn struct {
	ID          string `json:"id"`
	Description string `json:"description"`
	AmountCents int64  `json:"amount_cents"`
	Status      string `json:"status"`
}

// TestBankImportAndReconciliation imports a statement twice, reconciles each line by a
// different route and checks that unmatching leaves the ledger untouched.
func TestBankImportAndReconciliation(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Recon Co", true)
	cust := customer(t, c, "Acme Holdings")
	sales, phone := c.Account("4000"), c.Account("6700")

	var cheque, savings struct {
		ID              string `json:"id"`
		LedgerAccountID string `json:"ledger_account_id"`
		LedgerBalance   int64  `json:"ledger_balance_cents"`
	}
	c.Must(201, "POST", c.B("/bank-accounts"), map[string]any{"name": "Cheque", "opening_balance_cents": 1000000, "opening_balance_date": "2026-01-31"}, &cheque)
	c.Must(201, "POST", c.B("/bank-accounts"), map[string]any{"name": "Savings", "account_type": "savings"}, &savings)
	if cheque.LedgerBalance != 1000000 {
		t.Fatalf("opening balance not posted: %+v", cheque)
	}

	var inv invoice
	c.Must(201, "POST", c.B("/invoices"), map[string]any{"customer_id": cust, "issue_date": "2026-02-01", "issue": true, "lines": []map[string]any{
		{"description": "Website", "quantity": "1", "unit_price_cents": 100000, "account_id": sales}}}, &inv)

	csv := []byte("Statement for Cheque\n\nDate,Description,Amount,Balance\n" +
		"02/02/2026,ACME HOLDINGS INV-000001,1150.00,11150.00\n" +
		"03/02/2026,DEBIT ORDER TELKOM MOBILE,-575.00,10575.00\n" +
		"04/02/2026,TRANSFER TO SAVINGS,-1000.00,9575.00\n" +
		"Closing balance,,,9575.00\n")
	var imp struct {
		RowsImported  int `json:"rows_imported"`
		RowsDuplicate int `json:"rows_duplicate"`
		RowsFailed    int `json:"rows_failed"`
	}
	if s := upload(t, c, c.B("/bank-imports"), map[string]string{"bank_account_id": cheque.ID}, "feb.csv", csv, &imp); s != 201 || imp.RowsImported != 3 {
		t.Fatalf("import: %d %+v", s, imp)
	}
	if s := upload(t, c, c.B("/bank-imports"), map[string]string{"bank_account_id": cheque.ID}, "feb-again.csv", csv, &imp); s != 201 || imp.RowsImported != 0 || imp.RowsDuplicate != 3 {
		t.Fatalf("re-import must detect duplicates: %d %+v", s, imp)
	}

	var lines struct{ Data []bankTxn }
	c.Must(200, "GET", c.B("/bank-transactions?bank_account_id="+cheque.ID), nil, &lines)
	byDesc := map[string]bankTxn{}
	for _, l := range lines.Data {
		byDesc[l.Description] = l
	}
	receipt, telkom, transfer := byDesc["ACME HOLDINGS INV-000001"], byDesc["DEBIT ORDER TELKOM MOBILE"], byDesc["TRANSFER TO SAVINGS"]
	if receipt.AmountCents != 115000 || telkom.AmountCents != -57500 || transfer.AmountCents != -100000 {
		t.Fatalf("parsed lines: %+v", lines.Data)
	}

	// 1. The receipt suggests the invoice it names, and becomes a payment.
	var sug struct {
		Documents []struct {
			ID    string `json:"id"`
			Score int    `json:"score"`
		} `json:"documents"`
	}
	c.Must(200, "GET", c.B("/bank-transactions/"+receipt.ID+"/suggestions"), nil, &sug)
	if len(sug.Documents) == 0 || sug.Documents[0].ID != inv.ID || sug.Documents[0].Score != 100 {
		t.Fatalf("invoice not suggested: %+v", sug)
	}
	var res struct {
		BankTransaction bankTxn `json:"bank_transaction"`
		PaymentID       string  `json:"payment_id"`
	}
	c.Must(200, "POST", c.B("/reconciliation"), map[string]any{"bank_transaction_id": receipt.ID, "action": "receive_payment", "customer_id": cust,
		"allocations": []map[string]any{{"invoice_id": inv.ID, "amount_cents": 115000}}}, &res)
	if res.BankTransaction.Status != "reconciled" {
		t.Fatalf("receipt not reconciled: %+v", res)
	}
	c.Must(200, "GET", c.B("/invoices/"+inv.ID), nil, &inv)
	if inv.Status != "paid" {
		t.Fatalf("invoice not paid by reconciliation: %+v", inv)
	}
	var e apiErr
	if s := c.Do("POST", c.B("/payments/"+res.PaymentID+"/reverse"), map[string]any{"reason": "x", "date": "2026-02-05"}, &e); s != 409 {
		t.Fatalf("reconciled payment reversed: %d", s)
	}
	c.Must(409, "POST", c.B("/reconciliation"), map[string]any{"bank_transaction_id": receipt.ID, "action": "categorize", "account_id": sales}, nil)

	// 2. The debit order is categorised with VAT extracted from the inclusive amount.
	c.Must(200, "POST", c.B("/reconciliation"), map[string]any{"bank_transaction_id": telkom.ID, "action": "categorize", "account_id": phone,
		"contact_name": "Telkom"}, nil)
	if balance(t, c, phone) != 50000 {
		t.Fatalf("telephone expense should be net of VAT: %d", balance(t, c, phone))
	}

	// 3. The transfer posts between the two bank ledger accounts.
	c.Must(200, "POST", c.B("/reconciliation"), map[string]any{"bank_transaction_id": transfer.ID, "action": "transfer",
		"counterpart_bank_account_id": savings.ID}, nil)
	if balance(t, c, savings.LedgerAccountID) != 100000 {
		t.Fatal("transfer did not reach savings")
	}

	type status struct {
		BankAccountID   string `json:"bank_account_id"`
		Statement       int64  `json:"statement_balance_cents"`
		Ledger          int64  `json:"ledger_balance_cents"`
		Unrecorded      int    `json:"unrecorded_count"`
		Unpresented     int    `json:"unpresented_count"`
		Difference      *int64 `json:"difference_cents"`
		ReconciledPctBP int64  `json:"reconciled_pct_bp"`
	}
	var st struct{ Data []status }
	c.Must(200, "GET", c.B("/reconciliation/status?bank_account_id="+cheque.ID), nil, &st)
	if len(st.Data) != 1 || st.Data[0].Statement != 957500 || st.Data[0].Ledger != 957500 || st.Data[0].Difference == nil ||
		*st.Data[0].Difference != 0 || st.Data[0].Unrecorded != 0 || st.Data[0].Unpresented != 0 || st.Data[0].ReconciledPctBP != 10000 {
		t.Fatalf("status: %+v", st.Data)
	}

	// Unmatching leaves the posted transaction in place; it then shows as a ledger match.
	ledgerBefore := balance(t, c, cheque.LedgerAccountID)
	c.Must(200, "POST", c.B("/reconciliation/"+telkom.ID+"/unmatch"), nil, nil)
	if balance(t, c, cheque.LedgerAccountID) != ledgerBefore || balance(t, c, phone) != 50000 {
		t.Fatal("unmatch must not change the ledger")
	}
	var sug2 struct {
		LedgerMatches []struct {
			JournalLineID string `json:"journal_line_id"`
		} `json:"ledger_matches"`
	}
	c.Must(200, "GET", c.B("/bank-transactions/"+telkom.ID+"/suggestions"), nil, &sug2)
	if len(sug2.LedgerMatches) != 1 {
		t.Fatalf("posted line not offered after unmatch: %+v", sug2)
	}
	if s := c.Do("POST", c.B("/reconciliation"), map[string]any{"bank_transaction_id": receipt.ID, "action": "match",
		"journal_line_ids": []string{sug2.LedgerMatches[0].JournalLineID}}, &e); s != 409 {
		t.Fatalf("matched an already reconciled bank line: %d", s)
	}
	if s := c.Do("POST", c.B("/reconciliation"), map[string]any{"bank_transaction_id": transfer.ID, "action": "match",
		"journal_line_ids": []string{sug2.LedgerMatches[0].JournalLineID}}, &e); s != 409 {
		t.Fatalf("matched a reconciled line: %d", s)
	}
	c.Must(200, "POST", c.B("/reconciliation"), map[string]any{"bank_transaction_id": telkom.ID, "action": "match",
		"journal_line_ids": []string{sug2.LedgerMatches[0].JournalLineID}}, nil)

	// Next month's Telkom debit order is categorised the same way.
	march := []byte("Date,Description,Amount\n03/03/2026,DEBIT ORDER TELKOM MOBILE,-575.00\n")
	upload(t, c, c.B("/bank-imports"), map[string]string{"bank_account_id": cheque.ID}, "mar.csv", march, nil)
	c.Must(200, "GET", c.B("/bank-transactions?status=unreconciled&bank_account_id="+cheque.ID), nil, &lines)
	if len(lines.Data) != 1 {
		t.Fatalf("march lines: %+v", lines.Data)
	}
	var sug3 struct {
		Categories []struct {
			AccountID string `json:"account_id"`
		} `json:"categories"`
	}
	c.Must(200, "GET", c.B("/bank-transactions/"+lines.Data[0].ID+"/suggestions"), nil, &sug3)
	if len(sug3.Categories) == 0 || sug3.Categories[0].AccountID != phone {
		t.Fatalf("category not learned: %+v", sug3)
	}

	// Exclusion needs a reason and can be undone.
	c.Must(422, "POST", c.B("/bank-transactions/"+lines.Data[0].ID+"/exclude"), map[string]any{}, nil)
	c.Must(200, "POST", c.B("/bank-transactions/"+lines.Data[0].ID+"/exclude"), map[string]any{"reason": "duplicate on statement"}, nil)
	c.Must(200, "POST", c.B("/bank-transactions/"+lines.Data[0].ID+"/include"), nil, nil)
}

// TestTenantIsolation proves one business cannot see or reference another's records, whether by
// the other business's path or by its record ids under its own path.
func TestTenantIsolation(t *testing.T) {
	env := testkit.New(t)
	a := env.Signup("Alpha", true)
	b := env.Signup("Beta", true)
	custA := customer(t, a, "Alpha's client")
	var invA invoice
	a.Must(201, "POST", a.B("/invoices"), map[string]any{"customer_id": custA, "issue_date": "2026-02-01", "issue": true, "lines": []map[string]any{
		{"description": "Work", "quantity": "1", "unit_price_cents": 10000, "account_id": a.Account("4000")}}}, &invA)

	b.Must(404, "GET", "/api/v1/businesses/"+a.Biz+"/invoices", nil, nil)
	b.Must(404, "GET", b.B("/invoices/"+invA.ID), nil, nil)
	b.Must(404, "GET", b.B("/customers/"+custA), nil, nil)
	var list struct{ Data []any }
	b.Must(200, "GET", b.B("/invoices"), nil, &list)
	if len(list.Data) != 0 {
		t.Fatal("Beta sees Alpha's invoices")
	}
	// Beta cannot raise an invoice against Alpha's customer or post to Alpha's accounts.
	if s := b.Do("POST", b.B("/invoices"), map[string]any{"customer_id": custA, "issue_date": "2026-02-01", "lines": []map[string]any{
		{"description": "x", "quantity": "1", "unit_price_cents": 100, "account_id": b.Account("4000")}}}, nil); s < 400 || s >= 500 {
		t.Fatalf("cross-tenant customer accepted: %d", s)
	}
	if s := b.Do("POST", b.B("/journal-entries"), map[string]any{"entry_date": "2026-02-01", "description": "x", "lines": []map[string]any{
		{"account_id": a.Account("1050"), "debit_cents": 100}, {"account_id": b.Account("3000"), "credit_cents": 100}}}, nil); s < 400 || s >= 500 {
		t.Fatalf("cross-tenant account accepted: %d", s)
	}
	var ledger struct {
		Lines []any `json:"lines"`
	}
	b.Must(200, "GET", b.B("/ledger"), nil, &ledger)
	if len(ledger.Lines) != 0 {
		t.Fatal("Beta's ledger shows lines it did not post")
	}
}
