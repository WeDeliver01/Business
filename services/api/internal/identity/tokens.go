package identity

import (
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/wedeliver01/business-os/services/api/internal/platform/crypto"
)

// Access tokens are short-lived and HMAC-signed: "v1.<purpose>.<session>.<user>.<unix exp>.<sig>".
// The session is still checked against the database on every request, so revocation is
// immediate; the signature only saves parsing garbage.
type claims struct {
	Purpose   string
	SessionID uuid.UUID
	UserID    uuid.UUID
	Expires   time.Time
}

func signToken(key []byte, c claims) string {
	body := fmt.Sprintf("v1.%s.%s.%s.%d", c.Purpose, c.SessionID, c.UserID, c.Expires.Unix())
	return body + "." + crypto.Sign(key, body)
}

func parseToken(key []byte, tok, purpose string) (claims, bool) {
	i := strings.LastIndex(tok, ".")
	if i < 0 {
		return claims{}, false
	}
	body, sig := tok[:i], tok[i+1:]
	if !crypto.Verify(key, body, sig) {
		return claims{}, false
	}
	parts := strings.Split(body, ".")
	if len(parts) != 5 || parts[0] != "v1" || parts[1] != purpose {
		return claims{}, false
	}
	sid, err1 := uuid.Parse(parts[2])
	uid, err2 := uuid.Parse(parts[3])
	exp, err3 := strconv.ParseInt(parts[4], 10, 64)
	if err1 != nil || err2 != nil || err3 != nil {
		return claims{}, false
	}
	c := claims{Purpose: purpose, SessionID: sid, UserID: uid, Expires: time.Unix(exp, 0)}
	if time.Now().After(c.Expires) {
		return claims{}, false
	}
	return c, true
}
