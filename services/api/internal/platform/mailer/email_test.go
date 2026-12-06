package mailer

import (
	"io"
	"mime"
	"mime/multipart"
	"net/mail"
	"strings"
	"testing"
)

func sample() Email {
	return Email{
		Site:      "https://business.example.co.za",
		Preheader: "R 99.00 by EFT",
		Eyebrow:   "Invoice MYB000123",
		Title:     "Your invoice is ready",
		Lead:      []string{"Hello <Thandi> & co, here is your invoice."},
		Figure:    &Figure{Label: "Amount due", Value: "R 99.00", Caption: "Due by 13 December 2026"},
		Panels: []Panel{{Title: "Pay by EFT", Rows: []Row{{Label: "Bank", Value: "Test Bank"}, {Label: "Account number", Value: "62000000000", Mono: true}},
			Highlight: &Row{Label: "Payment reference", Value: "MYB000123"}, Note: "Use the reference exactly as shown."}},
		Button: &Button{Label: "Accept invitation", URL: "https://business.example.co.za/accept-invite?token=abc.def", Fallback: true},
		Note:   "If you did not ask for this, ignore this email.",
		Footer: "Sent to thandi@example.co.za.",
	}
}

func TestRenderCarriesTheSameWordsInBothParts(t *testing.T) {
	html, text := sample().Render("Invoice MYB000123")
	for _, want := range []string{"Your invoice is ready", "R 99.00", "62000000000", "MYB000123", "Use the reference exactly as shown.", "If you did not ask for this", "Sent to thandi@example.co.za."} {
		if !strings.Contains(html, want) || !strings.Contains(text, want) {
			t.Errorf("%q missing from a part", want)
		}
	}
	if !strings.Contains(text, "Accept invitation:\nhttps://business.example.co.za/accept-invite?token=abc.def\n") {
		t.Errorf("text part has no plain link:\n%s", text)
	}
	if !strings.Contains(html, `href="https://business.example.co.za/accept-invite?token=abc.def"`) {
		t.Error("button link missing from the HTML part")
	}
	// Names and business names come from users, so they are escaped.
	if strings.Contains(html, "<Thandi>") || !strings.Contains(html, "&lt;Thandi&gt; &amp; co") {
		t.Error("user text is not escaped in the HTML part")
	}
	if strings.Contains(html, "@sans") || strings.Contains(html, "@mono") {
		t.Error("font placeholders left in the HTML")
	}
	if !strings.Contains(html, "<!--[if mso]>") {
		t.Error("Outlook wrapper missing")
	}
}

func TestComposeSendsTextAndHTMLAsAlternatives(t *testing.T) {
	from := &mail.Address{Name: "Mind your Business", Address: "no-reply@example.co.za"}
	to := &mail.Address{Address: "thandi@example.co.za"}
	raw := string(compose(from, to, sample().Message(to.Address, "Invoice MYB000123")))
	for _, line := range strings.Split(raw, "\r\n") {
		if len(line) > 998 {
			t.Fatalf("line of %d bytes breaks the SMTP limit", len(line))
		}
	}
	msg, err := mail.ReadMessage(strings.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	mt, params, err := mime.ParseMediaType(msg.Header.Get("Content-Type"))
	if err != nil || mt != "multipart/alternative" {
		t.Fatalf("content type %q: %v", mt, err)
	}
	r := multipart.NewReader(msg.Body, params["boundary"])
	var types []string
	for {
		p, err := r.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(p) // the reader decodes quoted-printable
		types = append(types, p.Header.Get("Content-Type"))
		if !strings.Contains(string(body), "62000000000") {
			t.Errorf("%s part lost its content", p.Header.Get("Content-Type"))
		}
	}
	if len(types) != 2 || !strings.HasPrefix(types[0], "text/plain") || !strings.HasPrefix(types[1], "text/html") {
		t.Fatalf("parts: %v", types)
	}
}
