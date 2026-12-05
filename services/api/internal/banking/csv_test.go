package banking

import "testing"

func TestParseSignedAmountWithPreamble(t *testing.T) {
	data := []byte("Account,62000000001\nStatement period,Jan 2026\n\nDate,Description,Reference,Amount,Balance\n" +
		"2026/01/03,SALARY ACME,REF1,\"15,000.00\",\"20,000.00\"\n" +
		"2026/01/04,FEE,,-5.00,19995.00\n2026/01/04,FEE,,-5.00,19990.00\n,,,,\nClosing balance,,,,19990.00\n")
	rows, errs, err := Parse(data, Mapping{})
	if err != nil || len(errs) != 0 {
		t.Fatalf("parse: %v %v", err, errs)
	}
	if len(rows) != 3 || rows[0].Amount != 1500000 || rows[1].Amount != -500 {
		t.Fatalf("rows: %+v", rows)
	}
	if rows[1].Fingerprint == rows[2].Fingerprint {
		t.Fatal("two identical fees on one day must get different fingerprints")
	}
	if *rows[2].Balance != 1999000 {
		t.Fatal("balance column")
	}
}

func TestParseDebitCreditDayFirstSemicolon(t *testing.T) {
	data := []byte("Transaction Date;Details;Debit;Credit\n05/02/2026;Engen fuel;450,50;\n06/02/2026;Deposit;;1200,00\n")
	rows, errs, err := Parse(data, Mapping{})
	if err != nil || len(errs) != 0 {
		t.Fatalf("parse: %v %v", err, errs)
	}
	if rows[0].Amount != -45050 || rows[1].Amount != 120000 {
		t.Fatalf("amounts: %+v", rows)
	}
	if rows[0].Date.Month() != 2 || rows[0].Date.Day() != 5 {
		t.Fatalf("day-first date: %v", rows[0].Date)
	}
}

func TestParseReimportFingerprintsStable(t *testing.T) {
	data := []byte("Date,Description,Amount\n2026-03-01,Rent,-8000\n")
	a, _, _ := Parse(data, Mapping{})
	b, _, _ := Parse(data, Mapping{})
	if a[0].Fingerprint != b[0].Fingerprint {
		t.Fatal("fingerprints must be stable across imports")
	}
}

func TestParseRejectsBadRowsWithoutGuessing(t *testing.T) {
	data := []byte("Date,Description,Amount\n2026-03-01,Rent,-8000\n2026-13-45,Broken,-1\n2026-03-02,Weird,12.345\n")
	rows, errs, err := Parse(data, Mapping{})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || len(errs) != 2 {
		t.Fatalf("rows %d errs %v", len(rows), errs)
	}
}

func TestParseNoHeader(t *testing.T) {
	if _, _, err := Parse([]byte("a,b,c\n1,2,3\n"), Mapping{}); err == nil {
		t.Fatal("a file without recognisable headers must be rejected")
	}
}

func TestParseMapping(t *testing.T) {
	data := []byte("Posted,What,Rands\n2026-03-01,Rent,-8000\n")
	rows, _, err := Parse(data, Mapping{Date: "Posted", Description: "What", Amount: "Rands"})
	if err != nil || len(rows) != 1 || rows[0].Amount != -800000 {
		t.Fatalf("mapping: %v %+v", err, rows)
	}
}
