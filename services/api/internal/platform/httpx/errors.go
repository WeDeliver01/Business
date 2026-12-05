// Package httpx is the HTTP plumbing shared by every module: typed errors, JSON in and out,
// request IDs, logging, panics and security headers.
package httpx

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
)

// Error is an error the API is willing to show a client. Code is stable and machine readable;
// Message is for people.
type Error struct {
	Status  int               `json:"-"`
	Code    string            `json:"code"`
	Message string            `json:"message"`
	Fields  map[string]string `json:"fields,omitempty"`
}

func (e *Error) Error() string { return e.Code + ": " + e.Message }

func E(status int, code, format string, args ...any) *Error {
	return &Error{Status: status, Code: code, Message: fmt.Sprintf(format, args...)}
}

func BadRequest(code, format string, args ...any) *Error {
	return E(http.StatusBadRequest, code, format, args...)
}

func Unprocessable(code, format string, args ...any) *Error {
	return E(http.StatusUnprocessableEntity, code, format, args...)
}

func Conflict(code, format string, args ...any) *Error {
	return E(http.StatusConflict, code, format, args...)
}

func NotFound(what string) *Error {
	return E(http.StatusNotFound, "not_found", "%s not found", what)
}

func Forbidden(format string, args ...any) *Error {
	return E(http.StatusForbidden, "forbidden", format, args...)
}

var Unauthorized = &Error{Status: http.StatusUnauthorized, Code: "unauthenticated", Message: "sign in to continue"}

// Invalid is a validation failure with per-field messages.
func Invalid(fields map[string]string) *Error {
	return &Error{Status: http.StatusUnprocessableEntity, Code: "validation_failed", Message: "some fields need attention", Fields: fields}
}

// toAPIError maps any error to something safe to return. Unknown errors become a 500 with no
// detail; the detail goes to the log with the request ID.
func toAPIError(ctx context.Context, err error) *Error {
	var ae *Error
	if errors.As(err, &ae) {
		return ae
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return NotFound("record")
	}
	if errors.Is(err, context.Canceled) {
		return E(499, "cancelled", "request cancelled")
	}
	if pe, ok := database.PgError(err); ok {
		switch pe.Code {
		case "23505":
			return Conflict("duplicate", "a record with these details already exists (%s)", humanConstraint(pe.ConstraintName))
		case "23503":
			return Unprocessable("invalid_reference", "a referenced record does not exist in this business")
		case "23514":
			// Our own triggers raise check_violation with a message written for people.
			if pe.Message != "" && !strings.Contains(pe.Message, "violates check constraint") {
				return Unprocessable("rule_violation", "%s", pe.Message)
			}
			return Unprocessable("invalid_value", "a value is outside the allowed range (%s)", humanConstraint(pe.ConstraintName))
		case "23001":
			return Conflict("immutable", "%s", pe.Message)
		case "22P02", "22003", "22007", "22008":
			return BadRequest("invalid_value", "a value has the wrong format")
		case "42501":
			return Forbidden("not permitted")
		case "40001", "40P01":
			return Conflict("retry", "the record changed while saving; try again")
		}
	}
	slog.ErrorContext(ctx, "unhandled error", "err", err, "request_id", RequestID(ctx))
	return E(http.StatusInternalServerError, "internal", "something went wrong; quote request %s if it keeps happening", RequestID(ctx))
}

func humanConstraint(name string) string {
	if name == "" {
		return "constraint"
	}
	return strings.ReplaceAll(name, "_", " ")
}
