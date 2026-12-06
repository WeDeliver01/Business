package business

import "testing"

func TestSlugify(t *testing.T) {
	for in, want := range map[string]string{
		"Harbour & Vine (Pty) Ltd":        "harbour-and-vine",
		"Ashley Refiloe Media":            "ashley-refiloe-media",
		"Café Ndlovu CC":                  "cafe-ndlovu",
		"  Mzansi   Builders, Pty. Ltd. ": "mzansi-builders",
		"CC Media":                        "cc-media",
		"Ltd":                             "ltd",
		"A1":                              "a1-business",
		"!!!":                             "business",
		"Thé Very Long Business Name That Goes On And On Forever Ltd": "the-very-long-business-name-that-goes-on-and",
	} {
		if got := Slugify(in); got != want {
			t.Errorf("Slugify(%q) = %q, want %q", in, got, want)
		}
		if !ValidSlug(Slugify(in)) {
			t.Errorf("Slugify(%q) = %q is not a valid slug", in, Slugify(in))
		}
	}
}

func TestValidSlug(t *testing.T) {
	for _, s := range []string{"abc", "harbour-and-vine", "b-2", "x9z"} {
		if !ValidSlug(s) {
			t.Errorf("%q should be valid", s)
		}
	}
	for _, s := range []string{"ab", "-abc", "abc-", "ABC", "a_b", "has space", "c87226f9-8d32-491e-8c5a-1086e8291180",
		"abcdefghijabcdefghijabcdefghijabcdefghijabcdefghijk"} {
		if ValidSlug(s) {
			t.Errorf("%q should be refused", s)
		}
	}
}
