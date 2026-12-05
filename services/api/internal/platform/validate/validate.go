// Package validate collects field errors for request bodies.
package validate

import (
	"fmt"
	"net/mail"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"
)

type V map[string]string

func (v V) Add(field, msg string) {
	if _, ok := v[field]; !ok {
		v[field] = msg
	}
}

func (v V) Required(field, value string) {
	if strings.TrimSpace(value) == "" {
		v.Add(field, "is required")
	}
}

func (v V) MaxLen(field, value string, n int) {
	if len([]rune(value)) > n {
		v.Add(field, fmt.Sprintf("must be at most %d characters", n))
	}
}

func (v V) Email(field, value string) {
	if value == "" {
		return
	}
	a, err := mail.ParseAddress(value)
	if err != nil || a.Address != value {
		v.Add(field, "must be a valid email address")
	}
}

func (v V) OneOf(field, value string, allowed ...string) {
	for _, a := range allowed {
		if value == a {
			return
		}
	}
	v.Add(field, "must be one of "+strings.Join(allowed, ", "))
}

func (v V) Date(field, value string) {
	if value == "" {
		return
	}
	if _, err := time.Parse(time.DateOnly, value); err != nil {
		v.Add(field, "must be a date in YYYY-MM-DD form")
	}
}

func (v V) UUID(field, value string) {
	if value == "" {
		return
	}
	if _, err := uuid.Parse(value); err != nil {
		v.Add(field, "must be an id")
	}
}

func (v V) Positive(field string, n int64) {
	if n <= 0 {
		v.Add(field, "must be greater than zero")
	}
}

func (v V) NonNegative(field string, n int64) {
	if n < 0 {
		v.Add(field, "must not be negative")
	}
}

var vatRe = regexp.MustCompile(`^4[0-9]{9}$`)

// VATNumber checks the South African VAT number shape: ten digits starting with 4.
func (v V) VATNumber(field, value string) {
	if value != "" && !vatRe.MatchString(value) {
		v.Add(field, "must be a 10-digit South African VAT number starting with 4")
	}
}

func (v V) Result() map[string]string {
	if len(v) == 0 {
		return nil
	}
	return v
}

// ParseDate parses YYYY-MM-DD, returning the zero time for "".
func ParseDate(s string) (time.Time, error) {
	if s == "" {
		return time.Time{}, nil
	}
	return time.Parse(time.DateOnly, s)
}
