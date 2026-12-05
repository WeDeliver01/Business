package identity

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"fmt"
	"strings"

	"golang.org/x/crypto/argon2"
)

// Argon2id parameters follow the OWASP baseline (m=19 MiB, t=2, p=1), raised to 64 MiB.
const (
	argonTime    = 2
	argonMemory  = 64 * 1024
	argonThreads = 1
	argonKeyLen  = 32
)

func HashPassword(pw string) string {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		panic(err)
	}
	key := argon2.IDKey([]byte(pw), salt, argonTime, argonMemory, argonThreads, argonKeyLen)
	return fmt.Sprintf("$argon2id$v=19$m=%d,t=%d,p=%d$%s$%s", argonMemory, argonTime, argonThreads,
		base64.RawStdEncoding.EncodeToString(salt), base64.RawStdEncoding.EncodeToString(key))
}

func CheckPassword(encoded, pw string) bool {
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[1] != "argon2id" {
		return false
	}
	var m, t uint32
	var p uint8
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &m, &t, &p); err != nil {
		return false
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil {
		return false
	}
	want, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil {
		return false
	}
	got := argon2.IDKey([]byte(pw), salt, t, m, p, uint32(len(want)))
	return subtle.ConstantTimeCompare(got, want) == 1
}

// dummyHash is checked when the email is unknown so response time does not reveal accounts.
var dummyHash = HashPassword("not-a-real-password-for-timing")

var common = map[string]bool{
	"password1234": true, "123456789012": true, "qwertyuiop12": true, "password123!": true,
	"letmein12345": true, "welcome12345": true, "businessos123": true, "administrator": true,
}

// PasswordProblem returns why a password is not acceptable, or "".
func PasswordProblem(pw, email string) string {
	if len([]rune(pw)) < 12 {
		return "must be at least 12 characters"
	}
	if len(pw) > 256 {
		return "must be at most 256 characters"
	}
	low := strings.ToLower(pw)
	if common[low] {
		return "is too common"
	}
	if local, _, _ := strings.Cut(strings.ToLower(email), "@"); len(local) >= 4 && strings.Contains(low, local) {
		return "must not contain your email address"
	}
	return ""
}
