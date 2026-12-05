package banking

import (
	"bytes"
	"crypto/sha256"
	"encoding/csv"
	"encoding/hex"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
)

// Row is one parsed statement line. Amount is signed: positive is money in.
type Row struct {
	Line        int
	Date        time.Time
	Description string
	Reference   string
	Amount      int64
	Balance     *int64
	Fingerprint string
}

type RowError struct {
	Line    int    `json:"line"`
	Message string `json:"message"`
}

// Mapping names the columns by header text. Empty fields are detected.
type Mapping struct {
	Date, Description, Reference, Amount, Debit, Credit, Balance string
	DateFormat                                                   string
}

var headerWords = map[string][]string{
	"date":        {"date", "transaction date", "posting date", "trans date", "value date", "posted date", "txn date"},
	"description": {"description", "details", "narrative", "transaction description", "particulars", "transaction details", "memo"},
	"reference":   {"reference", "ref", "customer reference", "cheque number", "cheque no", "transaction reference"},
	"amount":      {"amount", "transaction amount", "value", "amount (zar)", "amount zar"},
	"debit":       {"debit", "debits", "money out", "withdrawal", "withdrawals", "debit amount", "out"},
	"credit":      {"credit", "credits", "money in", "deposit", "deposits", "credit amount", "in"},
	"balance":     {"balance", "running balance", "closing balance", "available balance"},
}

var dateLayouts = []string{
	"2006-01-02", "2006/01/02", "02/01/2006", "2/1/2006", "02-01-2006", "02.01.2006", "20060102",
	"02 Jan 2006", "2 Jan 2006", "02-Jan-2006", "2-Jan-2006", "02 January 2006", "2 January 2006", "Jan 2, 2006",
	"02/01/06", "2006-01-02 15:04:05", "2006/01/02 15:04",
}

func norm(s string) string {
	s = strings.ToLower(strings.TrimSpace(strings.Trim(s, "\ufeff\"")))
	return strings.Join(strings.Fields(s), " ")
}

func detectDelimiter(data []byte) rune {
	lines := bytes.SplitN(data, []byte("\n"), 30)
	best, bestCount := ',', 0
	for _, d := range []rune{',', ';', '\t', '|'} {
		c := 0
		for _, l := range lines {
			c += bytes.Count(l, []byte(string(d)))
		}
		if c > bestCount {
			best, bestCount = d, c
		}
	}
	return best
}

// Parse reads a CSV statement. It finds the header row itself (banks put account details above
// it), then parses every row. Rows that fail are reported, never guessed.
func Parse(data []byte, m Mapping) ([]Row, []RowError, error) {
	if !utf8.Valid(data) {
		// Most SA bank exports are Windows-1252; map the high bytes we care about to spaces.
		b := make([]rune, 0, len(data))
		for _, c := range data {
			if c < 0x80 {
				b = append(b, rune(c))
			} else {
				b = append(b, ' ')
			}
		}
		data = []byte(string(b))
	}
	r := csv.NewReader(bytes.NewReader(data))
	r.Comma = detectDelimiter(data)
	r.FieldsPerRecord = -1
	r.LazyQuotes = true
	r.TrimLeadingSpace = true
	var records [][]string
	for {
		rec, err := r.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, nil, fmt.Errorf("the file is not a readable CSV: %v", err)
		}
		records = append(records, rec)
	}
	if len(records) == 0 {
		return nil, nil, fmt.Errorf("the file is empty")
	}
	headerIdx, cols := -1, map[string]int{}
	for i, rec := range records {
		if i > 40 {
			break
		}
		found := map[string]int{}
		for j, cell := range rec {
			c := norm(cell)
			for field, words := range headerWords {
				for _, w := range words {
					if c == w {
						if _, dup := found[field]; !dup {
							found[field] = j
						}
					}
				}
			}
		}
		for field, name := range map[string]string{"date": m.Date, "description": m.Description, "reference": m.Reference,
			"amount": m.Amount, "debit": m.Debit, "credit": m.Credit, "balance": m.Balance} {
			if name == "" {
				continue
			}
			for j, cell := range rec {
				if norm(cell) == norm(name) {
					found[field] = j
				}
			}
		}
		_, hasDate := found["date"]
		_, hasAmount := found["amount"]
		_, hasDebit := found["debit"]
		_, hasCredit := found["credit"]
		if hasDate && (hasAmount || (hasDebit && hasCredit)) {
			headerIdx, cols = i, found
			break
		}
	}
	if headerIdx < 0 {
		return nil, nil, fmt.Errorf("could not find the column headings; the file needs a Date column and either Amount or Debit and Credit columns")
	}
	if _, ok := cols["description"]; !ok {
		return nil, nil, fmt.Errorf("could not find a Description column")
	}
	layout := m.DateFormat
	var rows []Row
	var errs []RowError
	seen := map[string]int{}
	cell := func(rec []string, field string) string {
		j, ok := cols[field]
		if !ok || j >= len(rec) {
			return ""
		}
		return strings.TrimSpace(rec[j])
	}
	for i := headerIdx + 1; i < len(records); i++ {
		rec := records[i]
		line := i + 1
		if allEmpty(rec) {
			continue
		}
		ds := cell(rec, "date")
		if ds == "" {
			continue // summary or footer rows
		}
		if layout == "" {
			layout = detectLayout(records[i:], cols["date"])
		}
		d, err := time.Parse(layout, ds)
		if err != nil && cell(rec, "amount") == "" && cell(rec, "debit") == "" && cell(rec, "credit") == "" {
			continue // footer rows such as "Closing balance"
		}
		if err != nil {
			errs = append(errs, RowError{Line: line, Message: fmt.Sprintf("date %q is not in the expected format", ds)})
			continue
		}
		var amt int64
		if _, ok := cols["amount"]; ok && cell(rec, "amount") != "" {
			amt, err = money.ParseCents(cell(rec, "amount"))
			if err != nil {
				errs = append(errs, RowError{Line: line, Message: err.Error()})
				continue
			}
		} else {
			debit, credit := cell(rec, "debit"), cell(rec, "credit")
			var dv, cv int64
			if debit != "" {
				if dv, err = money.ParseCents(debit); err != nil {
					errs = append(errs, RowError{Line: line, Message: "debit: " + err.Error()})
					continue
				}
			}
			if credit != "" {
				if cv, err = money.ParseCents(credit); err != nil {
					errs = append(errs, RowError{Line: line, Message: "credit: " + err.Error()})
					continue
				}
			}
			amt = abs(cv) - abs(dv)
		}
		if amt == 0 {
			continue // zero lines are informational (e.g. "balance brought forward")
		}
		desc := strings.Join(strings.Fields(cell(rec, "description")), " ")
		if desc == "" {
			desc = "(no description)"
		}
		row := Row{Line: line, Date: d, Description: desc, Reference: cell(rec, "reference"), Amount: amt}
		if b := cell(rec, "balance"); b != "" {
			if bv, err := money.ParseCents(b); err == nil {
				row.Balance = &bv
			}
		}
		key := d.Format(time.DateOnly) + "|" + strconv.FormatInt(amt, 10) + "|" + strings.ToLower(desc) + "|" + strings.ToLower(row.Reference)
		seen[key]++
		row.Fingerprint = fingerprint(key, seen[key])
		rows = append(rows, row)
	}
	return rows, errs, nil
}

// fingerprint identifies a statement line across imports. Identical lines on the same day
// (two R5 fees) are told apart by their occurrence number within the file.
func fingerprint(key string, occurrence int) string {
	h := sha256.Sum256([]byte(key + "|" + strconv.Itoa(occurrence)))
	return hex.EncodeToString(h[:16])
}

var digitsOnly = regexp.MustCompile(`^\d{8}$`)

// detectLayout picks the layout that parses the most dates in the column (ties go to the earlier layout). South
// African statements are day-first, which is why 02/01/2006 is tried before any month-first form.
func detectLayout(recs [][]string, col int) string {
	var samples []string
	for _, r := range recs {
		if col < len(r) && strings.TrimSpace(r[col]) != "" {
			samples = append(samples, strings.TrimSpace(r[col]))
		}
		if len(samples) >= 50 {
			break
		}
	}
	best, bestN := "2006-01-02", 0
	for _, l := range dateLayouts {
		n := 0
		for _, s := range samples {
			if l == "20060102" && !digitsOnly.MatchString(s) {
				continue
			}
			if _, err := time.Parse(l, s); err == nil {
				n++
			}
		}
		if n > bestN {
			best, bestN = l, n
		}
	}
	return best
}

func allEmpty(rec []string) bool {
	for _, c := range rec {
		if strings.TrimSpace(c) != "" {
			return false
		}
	}
	return true
}

func abs(v int64) int64 {
	if v < 0 {
		return -v
	}
	return v
}
