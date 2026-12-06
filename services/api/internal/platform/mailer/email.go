package mailer

import (
	"bytes"
	_ "embed"
	"html/template"
	"log/slog"
	"net/url"
	"strings"
)

// Email is the content of one transactional email. Every email uses the same layout, so senders
// describe what to say and never write markup. Render turns it into an HTML part and a plain-text
// part that carry the same words; the text part is what plain-text clients and tests read.
type Email struct {
	Site      string // public URL of the web app, shown in the footer
	Preheader string // the preview line inboxes show after the subject
	Eyebrow   string // a short label above the title
	Title     string
	Lead      []string // paragraphs under the title
	Figure    *Figure  // one large amount
	Panels    []Panel  // grouped details, such as an invoice or bank account
	Body      []string // paragraphs after the panels
	Button    *Button
	Note      string // small print under a hairline, such as "ignore this if it was not you"
	Footer    string // why this address got the email
}

type Figure struct{ Label, Value, Caption string }

type Panel struct {
	Title     string
	Rows      []Row
	Highlight *Row   // shown large under the rows, such as the payment reference
	Note      string // a line under the panel
}

type Row struct {
	Label, Value string
	Mono         bool // account numbers and references
}

// Button is the one call to action. Fallback also prints the link for clients that block buttons,
// which matters for single-use links such as password resets and invitations.
type Button struct {
	Label, URL string
	Fallback   bool
}

//go:embed layout.html
var layoutHTML string

// Fonts are the platform's own: San Francisco on Apple devices, Segoe UI on Windows, then
// Helvetica and Arial. Web fonts are left out because most mail clients block them.
var fonts = strings.NewReplacer(
	"@sans", "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'Helvetica Neue', Helvetica, Arial, sans-serif",
	"@display", "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Segoe UI', 'Helvetica Neue', Helvetica, Arial, sans-serif",
	"@mono", "'SF Mono', ui-monospace, Menlo, Consolas, 'Courier New', monospace",
)

var layout = template.Must(template.New("email").Funcs(template.FuncMap{
	// Padding after the preheader keeps inboxes from previewing the body text after it.
	"spacer": func() template.HTML { return template.HTML(strings.Repeat("&#847;&zwnj;&nbsp;", 60)) },
	// Outlook on Windows ignores max-width, so it gets a fixed-width table instead.
	"msoOpen": func() template.HTML {
		return `<!--[if mso]><table role="presentation" width="560" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->`
	},
	"msoClose": func() template.HTML { return `<!--[if mso]></td></tr></table><![endif]-->` },
	"breakable": func(s string) template.HTML {
		// Long links wrap at their slashes and separators instead of widening the card.
		var b strings.Builder
		for _, r := range s {
			b.WriteString(template.HTMLEscapeString(string(r)))
			if strings.ContainsRune("/?&=.", r) {
				b.WriteString("<wbr>")
			}
		}
		return template.HTML(b.String())
	},
}).Parse(fonts.Replace(layoutHTML)))

type view struct {
	Email
	Host    string
	Subject string
}

// Message renders e into a message with both parts.
func (e Email) Message(to, subject string) Message {
	html, text := e.Render(subject)
	return Message{To: to, Subject: subject, Text: text, HTML: html}
}

// Render returns the HTML and plain-text versions of e.
func (e Email) Render(subject string) (string, string) {
	v := view{Email: e, Subject: subject}
	if u, err := url.Parse(e.Site); err == nil {
		v.Host = u.Host
	}
	var b bytes.Buffer
	if err := layout.Execute(&b, v); err != nil {
		// The template is fixed and parsed at start-up, so this is a programming error. The text
		// part still carries the whole message, so it goes out without the HTML part.
		slog.Error("email layout", "subject", subject, "err", err)
		b.Reset()
	}
	return b.String(), e.text()
}

func (e Email) text() string {
	var b strings.Builder
	para := func(s string) {
		if s != "" {
			b.WriteString(s + "\n\n")
		}
	}
	para(e.Title)
	for _, p := range e.Lead {
		para(p)
	}
	if f := e.Figure; f != nil {
		line := f.Label + ": " + f.Value
		if f.Caption != "" {
			line += " (" + f.Caption + ")"
		}
		para(line)
	}
	for _, p := range e.Panels {
		if p.Title != "" {
			b.WriteString(p.Title + "\n")
		}
		for _, r := range p.Rows {
			b.WriteString("  " + r.Label + ": " + r.Value + "\n")
		}
		if h := p.Highlight; h != nil {
			b.WriteString("  " + h.Label + ": " + h.Value + "\n")
		}
		b.WriteString("\n")
		para(p.Note)
	}
	for _, p := range e.Body {
		para(p)
	}
	if bt := e.Button; bt != nil {
		para(bt.Label + ":\n" + bt.URL)
	}
	para(e.Note)
	para(e.Footer)
	return strings.TrimRight(b.String(), "\n") + "\n"
}
