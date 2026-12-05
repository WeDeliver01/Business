package mailer

import (
	"net/mail"
	"strings"
	"testing"
)

func TestComposeCannotInjectHeaders(t *testing.T) {
	from := &mail.Address{Name: "Mind your Business", Address: "no-reply@example.co.za"}
	to := &mail.Address{Name: "Thandi\r\nBcc: attacker@example.com", Address: "thandi@example.co.za"}
	raw := string(compose(from, to, Message{Subject: "Invite\r\nBcc: attacker@example.com", Text: "line one\nline two"}))
	head, body, ok := strings.Cut(raw, "\r\n\r\n")
	if !ok {
		t.Fatal("no header/body separator")
	}
	for _, line := range strings.Split(head, "\r\n") {
		if strings.HasPrefix(strings.ToLower(line), "bcc:") {
			t.Fatalf("injected header: %q", line)
		}
	}
	msg, err := mail.ReadMessage(strings.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	if got := msg.Header.Get("To"); !strings.Contains(got, "thandi@example.co.za") {
		t.Fatalf("To = %q", got)
	}
	if body != "line one\r\nline two\r\n" {
		t.Fatalf("body = %q", body)
	}
}
