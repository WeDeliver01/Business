// Package money holds the only arithmetic the platform does on amounts.
//
// Amounts are int64 minor units (cents). Quantities are fixed-point with four decimals, stored
// as NUMERIC(18,4) and carried in Go as Qty (value x 10^4). Rates are basis points. Every
// rounding step is half away from zero and happens in exactly one place in this file.
package money

import (
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"strconv"
	"strings"
)

// QtyScale is the number of Qty units in one whole unit.
const QtyScale = 10000

// Qty is a non-float quantity with four decimal places.
type Qty int64

// ParseQty parses "2", "2.5" or "0.0125". More than four decimals is an error, not a rounding.
func ParseQty(s string) (Qty, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0, errors.New("empty quantity")
	}
	neg := strings.HasPrefix(s, "-")
	if neg {
		s = s[1:]
	}
	whole, frac, _ := strings.Cut(s, ".")
	if whole == "" {
		whole = "0"
	}
	if len(frac) > 4 {
		return 0, fmt.Errorf("quantity %q has more than four decimal places", s)
	}
	for len(frac) < 4 {
		frac += "0"
	}
	w, err := strconv.ParseInt(whole, 10, 64)
	if err != nil {
		return 0, fmt.Errorf("invalid quantity %q", s)
	}
	f, err := strconv.ParseInt(frac, 10, 64)
	if err != nil {
		return 0, fmt.Errorf("invalid quantity %q", s)
	}
	if w > (1<<62)/QtyScale {
		return 0, fmt.Errorf("quantity %q is too large", s)
	}
	q := Qty(w*QtyScale + f)
	if neg {
		q = -q
	}
	return q, nil
}

// QtyFromInt returns n whole units.
func QtyFromInt(n int64) Qty { return Qty(n * QtyScale) }

func (q Qty) String() string {
	neg := q < 0
	v := int64(q)
	if neg {
		v = -v
	}
	s := fmt.Sprintf("%d.%04d", v/QtyScale, v%QtyScale)
	s = strings.TrimRight(strings.TrimRight(s, "0"), ".")
	if neg {
		s = "-" + s
	}
	return s
}

// MarshalJSON emits a string so no client ever parses a quantity as a float.
func (q Qty) MarshalJSON() ([]byte, error) { return json.Marshal(q.String()) }

// UnmarshalJSON accepts "2.5" or 2.5. A JSON number is read from its literal text, never via float64.
func (q *Qty) UnmarshalJSON(b []byte) error {
	s := strings.TrimSpace(string(b))
	if strings.HasPrefix(s, `"`) {
		var str string
		if err := json.Unmarshal(b, &str); err != nil {
			return err
		}
		s = str
	}
	if strings.ContainsAny(s, "eE") {
		return fmt.Errorf("quantity %q must not use exponent notation", s)
	}
	v, err := ParseQty(s)
	if err != nil {
		return err
	}
	*q = v
	return nil
}

// Scan reads NUMERIC from Postgres (delivered as text).
func (q *Qty) Scan(src any) error {
	switch v := src.(type) {
	case string:
		p, err := ParseQty(v)
		*q = p
		return err
	case []byte:
		p, err := ParseQty(string(v))
		*q = p
		return err
	case int64:
		*q = QtyFromInt(v)
		return nil
	case nil:
		*q = 0
		return nil
	}
	return fmt.Errorf("cannot scan %T into Qty", src)
}

// Value writes NUMERIC as text.
func (q Qty) Value() (driver.Value, error) { return q.String(), nil }

// divRound divides n by d rounding half away from zero. d must be positive.
func divRound(n, d *big.Int) int64 {
	q, r := new(big.Int).QuoRem(n, d, new(big.Int))
	twice := new(big.Int).Mul(new(big.Int).Abs(r), big.NewInt(2))
	if twice.Cmp(d) >= 0 {
		if n.Sign() < 0 {
			q.Sub(q, big.NewInt(1))
		} else {
			q.Add(q, big.NewInt(1))
		}
	}
	return q.Int64()
}

// Extend returns quantity x unit price, rounded to the cent.
func Extend(q Qty, unitCents int64) int64 {
	n := new(big.Int).Mul(big.NewInt(int64(q)), big.NewInt(unitCents))
	return divRound(n, big.NewInt(QtyScale))
}

// ApplyBP returns amount x bp / 10000, rounded to the cent.
func ApplyBP(amount int64, bp int64) int64 {
	n := new(big.Int).Mul(big.NewInt(amount), big.NewInt(bp))
	return divRound(n, big.NewInt(10000))
}

// LineAmounts is the result of pricing one document line.
type LineAmounts struct {
	Subtotal int64 `json:"subtotal_cents"` // excluding tax, after discount
	Tax      int64 `json:"tax_cents"`
	Total    int64 `json:"total_cents"`
}

// PriceLine prices a document line. When inclusive is true the unit price already includes tax
// and the tax is extracted (total x rate / (1 + rate)); otherwise tax is added on top. Tax is
// rounded per line, which SARS accepts and keeps every line independently verifiable.
func PriceLine(q Qty, unitCents int64, discountBP int64, rateBP int64, inclusive bool) LineAmounts {
	gross := Extend(q, unitCents)
	net := gross - ApplyBP(gross, discountBP)
	if inclusive {
		n := new(big.Int).Mul(big.NewInt(net), big.NewInt(rateBP))
		tax := divRound(n, big.NewInt(10000+rateBP))
		return LineAmounts{Subtotal: net - tax, Tax: tax, Total: net}
	}
	tax := ApplyBP(net, rateBP)
	return LineAmounts{Subtotal: net, Tax: tax, Total: net + tax}
}

// TaxFromInclusive extracts the tax contained in a tax-inclusive total.
func TaxFromInclusive(total int64, rateBP int64) int64 {
	n := new(big.Int).Mul(big.NewInt(total), big.NewInt(rateBP))
	return divRound(n, big.NewInt(10000+rateBP))
}

// Ratio returns num/den in basis points, rounded, and false when den is zero.
func Ratio(num, den int64) (int64, bool) {
	if den == 0 {
		return 0, false
	}
	n := new(big.Int).Mul(big.NewInt(num), big.NewInt(10000))
	d := big.NewInt(den)
	if den < 0 {
		n.Neg(n)
		d.Neg(d)
	}
	return divRound(n, d), true
}

// MulDiv returns a x b / c rounded, using big integers so nothing overflows.
func MulDiv(a, b, c int64) int64 {
	if c == 0 {
		return 0
	}
	n := new(big.Int).Mul(big.NewInt(a), big.NewInt(b))
	d := big.NewInt(c)
	if c < 0 {
		n.Neg(n)
		d.Neg(d)
	}
	return divRound(n, d)
}

// Allocate splits total across weights so the parts sum exactly to total (largest remainder).
func Allocate(total int64, weights []int64) []int64 {
	out := make([]int64, len(weights))
	var sum int64
	for _, w := range weights {
		sum += w
	}
	if sum == 0 {
		return out
	}
	var used int64
	rems := make([]int64, len(weights))
	for i, w := range weights {
		n := new(big.Int).Mul(big.NewInt(total), big.NewInt(w))
		q, r := new(big.Int).QuoRem(n, big.NewInt(sum), new(big.Int))
		out[i] = q.Int64()
		rems[i] = r.Int64()
		used += out[i]
	}
	left := total - used
	for left != 0 {
		best := -1
		for i := range rems {
			if best == -1 || abs(rems[i]) > abs(rems[best]) {
				best = i
			}
		}
		step := int64(1)
		if left < 0 {
			step = -1
		}
		out[best] += step
		rems[best] = 0
		left -= step
	}
	return out
}

func abs(v int64) int64 {
	if v < 0 {
		return -v
	}
	return v
}

// Format renders cents as "R 1 234.56" for logs and plain-text exports.
func Format(cents int64) string {
	neg := cents < 0
	if neg {
		cents = -cents
	}
	whole := strconv.FormatInt(cents/100, 10)
	var b strings.Builder
	for i, r := range whole {
		if i > 0 && (len(whole)-i)%3 == 0 {
			b.WriteByte(' ')
		}
		b.WriteRune(r)
	}
	s := fmt.Sprintf("R %s.%02d", b.String(), cents%100)
	if neg {
		s = "-" + s
	}
	return s
}

// ParseCents parses a decimal money string such as "-1 234,56", "1234.5" or "R1,234.56" into cents.
// Used by CSV import, where banks disagree on separators. Returns an error rather than guessing
// when the string is ambiguous.
func ParseCents(s string) (int64, error) {
	s = strings.TrimSpace(s)
	s = strings.TrimPrefix(s, "R")
	s = strings.TrimSpace(s)
	neg := false
	if strings.HasPrefix(s, "(") && strings.HasSuffix(s, ")") {
		neg, s = true, s[1:len(s)-1]
	}
	if strings.HasSuffix(s, "-") {
		neg, s = true, strings.TrimSuffix(s, "-")
	}
	if strings.HasPrefix(s, "-") {
		neg, s = !neg, s[1:]
	}
	if strings.HasPrefix(s, "+") {
		s = s[1:]
	}
	if strings.HasSuffix(s, "Cr") || strings.HasSuffix(s, "CR") {
		s = strings.TrimSpace(s[:len(s)-2])
	}
	if strings.HasSuffix(s, "Dr") || strings.HasSuffix(s, "DR") {
		neg, s = !neg, strings.TrimSpace(s[:len(s)-2])
	}
	s = strings.ReplaceAll(s, " ", "")
	s = strings.ReplaceAll(s, " ", "")
	if s == "" {
		return 0, errors.New("empty amount")
	}
	lastDot := strings.LastIndex(s, ".")
	lastComma := strings.LastIndex(s, ",")
	dec := ""
	switch {
	case lastDot >= 0 && lastComma >= 0:
		if lastDot > lastComma {
			s = strings.ReplaceAll(s, ",", "")
		} else {
			s = strings.ReplaceAll(s, ".", "")
			s = strings.Replace(s, ",", ".", 1)
		}
	case lastComma >= 0:
		// "1,234" is a thousands separator; a single comma followed by one or two digits is a decimal comma.
		if d := len(s) - lastComma - 1; (d == 1 || d == 2) && strings.Count(s, ",") == 1 {
			s = strings.Replace(s, ",", ".", 1)
		} else {
			s = strings.ReplaceAll(s, ",", "")
		}
	}
	whole, frac, hasFrac := strings.Cut(s, ".")
	if hasFrac {
		dec = frac
	}
	if len(dec) > 2 {
		return 0, fmt.Errorf("amount %q has more than two decimal places", s)
	}
	for len(dec) < 2 {
		dec += "0"
	}
	if whole == "" {
		whole = "0"
	}
	w, err := strconv.ParseInt(whole, 10, 64)
	if err != nil {
		return 0, fmt.Errorf("invalid amount %q", s)
	}
	f, err := strconv.ParseInt(dec, 10, 64)
	if err != nil {
		return 0, fmt.Errorf("invalid amount %q", s)
	}
	v := w*100 + f
	if neg {
		v = -v
	}
	return v, nil
}
