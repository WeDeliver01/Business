// Package mailer sends transactional email. The log mailer is for development and tests; a
// provider adapter (SMTP or an API) implements the same interface in production.
package mailer

import (
	"context"
	"log/slog"
	"sync"
)

// Message is one email. Text is always sent; HTML, when set, is sent alongside it as the
// preferred part. Build both with Email.Message rather than by hand.
type Message struct {
	To      string
	Subject string
	Text    string
	HTML    string
}

type Mailer interface {
	Send(ctx context.Context, m Message) error
}

// Log writes messages to the structured log and keeps the last ones for tests.
type Log struct {
	mu   sync.Mutex
	Sent []Message
}

func (l *Log) Send(ctx context.Context, m Message) error {
	l.mu.Lock()
	l.Sent = append(l.Sent, m)
	if len(l.Sent) > 100 {
		l.Sent = l.Sent[1:]
	}
	l.mu.Unlock()
	slog.InfoContext(ctx, "email (log mailer)", "to", m.To, "subject", m.Subject)
	return nil
}

func (l *Log) Last() (Message, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.Sent) == 0 {
		return Message{}, false
	}
	return l.Sent[len(l.Sent)-1], true
}
