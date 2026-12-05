package money

import "testing"

func TestParseQty(t *testing.T) {
	cases := map[string]Qty{"2": 20000, "2.5": 25000, "0.0125": 125, "10.0000": 100000, "-1.5": -15000}
	for in, want := range cases {
		got, err := ParseQty(in)
		if err != nil || got != want {
			t.Fatalf("ParseQty(%q) = %d, %v; want %d", in, got, err, want)
		}
	}
	if _, err := ParseQty("1.23456"); err == nil {
		t.Fatal("five decimals must be rejected, not rounded")
	}
	if Qty(25000).String() != "2.5" || Qty(20000).String() != "2" {
		t.Fatal("String trims trailing zeros")
	}
}

func TestPriceLineExclusive(t *testing.T) {
	// 3 x R33.33 at 15%: 99.99 net, 15.00 tax (14.9985 rounds half up), 114.99 total.
	got := PriceLine(QtyFromInt(3), 3333, 0, 1500, false)
	if got != (LineAmounts{Subtotal: 9999, Tax: 1500, Total: 11499}) {
		t.Fatalf("got %+v", got)
	}
}

func TestPriceLineInclusive(t *testing.T) {
	// R115.00 inclusive at 15% is R100 + R15.
	got := PriceLine(QtyFromInt(1), 11500, 0, 1500, true)
	if got != (LineAmounts{Subtotal: 10000, Tax: 1500, Total: 11500}) {
		t.Fatalf("got %+v", got)
	}
	// Totals always reconcile: subtotal + tax == total.
	for unit := int64(1); unit < 5000; unit += 7 {
		l := PriceLine(Qty(12345), unit, 250, 1500, true)
		if l.Subtotal+l.Tax != l.Total {
			t.Fatalf("inclusive line does not add up: %+v", l)
		}
	}
}

func TestPriceLineDiscountAndZeroRate(t *testing.T) {
	got := PriceLine(QtyFromInt(10), 1000, 1000, 0, false) // 10% discount, zero rated
	if got != (LineAmounts{Subtotal: 9000, Tax: 0, Total: 9000}) {
		t.Fatalf("got %+v", got)
	}
}

func TestRoundingHalfAwayFromZero(t *testing.T) {
	if ApplyBP(5, 5000) != 3 || ApplyBP(-5, 5000) != -3 {
		t.Fatal("half rounds away from zero")
	}
	if Extend(Qty(5), 1) != 0 || Extend(Qty(5000), 1) != 1 {
		t.Fatal("Extend rounding")
	}
}

func TestAllocateSumsExactly(t *testing.T) {
	parts := Allocate(100, []int64{1, 1, 1})
	if parts[0]+parts[1]+parts[2] != 100 {
		t.Fatalf("allocation lost cents: %v", parts)
	}
	neg := Allocate(-1001, []int64{3, 7})
	if neg[0]+neg[1] != -1001 {
		t.Fatalf("negative allocation lost cents: %v", neg)
	}
}

func TestParseCents(t *testing.T) {
	cases := map[string]int64{
		"1234.56": 123456, "-1 234,56": -123456, "R1,234.56": 123456, "1.234,56": 123456,
		"(50.00)": -5000, "50.00-": -5000, "12": 1200, "0,5": 50, "1,234": 123400, "100.00 Cr": 10000, "100.00 Dr": -10000,
	}
	for in, want := range cases {
		got, err := ParseCents(in)
		if err != nil || got != want {
			t.Fatalf("ParseCents(%q) = %d, %v; want %d", in, got, err, want)
		}
	}
	if _, err := ParseCents("1.234"); err == nil {
		t.Fatal("three decimals must be rejected")
	}
}

func TestRatio(t *testing.T) {
	if r, ok := Ratio(1, 3); !ok || r != 3333 {
		t.Fatalf("Ratio(1,3) = %d", r)
	}
	if _, ok := Ratio(1, 0); ok {
		t.Fatal("division by zero must report false")
	}
}

func TestFormat(t *testing.T) {
	if Format(123456789) != "R 1 234 567.89" || Format(-5) != "-R 0.05" {
		t.Fatalf("Format: %s %s", Format(123456789), Format(-5))
	}
}
