// Package config reads process configuration from the environment once at start-up.
package config

import (
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	Env              string // development | test | staging | production
	HTTPAddr         string
	DatabaseURL      string // bos_app: subject to RLS
	MigrateURL       string // owner role, used only to run migrations
	AppSecret        []byte // HMAC key for access and MFA tokens
	EncryptionKey    []byte // 32-byte AES-256-GCM key for secrets at rest (MFA seeds, integration configs)
	PublicURL        string // web origin, for links in emails and the CORS / CSRF origin check
	AccessTokenTTL   time.Duration
	RefreshTokenTTL  time.Duration
	StorageDriver    string // local | s3
	StorageDir       string
	S3Endpoint       string
	S3Bucket         string
	S3AccessKey      string
	S3SecretKey      string
	S3UseSSL         bool
	S3Region         string
	MaxUploadBytes   int64
	CookieSecure     bool
	TrustProxyHeader bool
	AuthRatePerMin   int // per IP on /auth endpoints
	AuthBurst        int
	SMTPHost         string // empty: emails are logged (recipient and subject only), not sent
	SMTPPort         int
	SMTPUsername     string
	SMTPPassword     string
	MailFrom         string
	// Online stores. The API fetches store URLs that owners type in, so addresses on private
	// networks are refused unless this is set (tests and local development only).
	StoreAllowPrivateHosts bool
	StoreSyncInterval      time.Duration // how often connected stores are read; 0 turns scheduled syncs off
	// Membership billing: who invoices are from and the account members pay into by EFT.
	Billing Billing
	// PrivacyEmail reaches the Information Officer; legal documents and privacy emails show it.
	PrivacyEmail string
	// Features turns on capabilities held back until their legal, commercial and technical
	// conditions are met (see the runbook's release controls). Set only by deployment.
	Features Features
}

// Feature names a capability that stays off until a deployment turns it on.
type Feature string

const (
	// FundingMarketplace shows published funding opportunities to businesses. Off: the funding
	// section is a coming-soon page with the interest form.
	FundingMarketplace Feature = "funding_marketplace"
	// ThirdPartySharing lets a business authorise sharing its information with a verified funder
	// and lets an authorised package be produced for that funder.
	ThirdPartySharing Feature = "third_party_sharing"
	// ProviderIntegrations sends authorised packages to a funder's API.
	ProviderIntegrations Feature = "provider_integrations"
)

// KnownFeatures are every feature, in display order.
var KnownFeatures = []Feature{FundingMarketplace, ThirdPartySharing, ProviderIntegrations}

// Features is the set of features turned on.
type Features map[Feature]bool

func (f Features) On(x Feature) bool { return f[x] }

// ParseFeatures reads a comma-separated list, refusing names it does not know so a typo in a
// release control cannot pass silently.
func ParseFeatures(s string) (Features, error) {
	out := Features{}
	for _, part := range strings.Split(s, ",") {
		name := Feature(strings.TrimSpace(part))
		if name == "" {
			continue
		}
		if !slices.Contains(KnownFeatures, name) {
			return nil, fmt.Errorf("FEATURES: unknown feature %q", name)
		}
		out[name] = true
	}
	if out[ProviderIntegrations] && !out[ThirdPartySharing] {
		return nil, errors.New("FEATURES: provider_integrations needs third_party_sharing")
	}
	return out, nil
}

// Billing is the seller on membership invoices and the bank account for EFT payments. Bank
// details left empty are shown to members as not set up yet, never invented.
type Billing struct {
	SellerName        string `json:"name"`
	SellerAddress     string `json:"address"`
	SellerRegNumber   string `json:"registration_number"`
	SellerVATNumber   string `json:"vat_number"` // set: invoices are tax invoices with 15% VAT included
	Email             string `json:"email"`      // where members send proof of payment; also told of new invoices
	BankName          string `json:"bank_name"`
	BankAccountHolder string `json:"account_holder"`
	BankAccountNumber string `json:"account_number"`
	BankBranchCode    string `json:"branch_code"`
	BankAccountType   string `json:"account_type"`
}

// BankReady reports whether members can be told where to pay.
func (b Billing) BankReady() bool {
	return b.BankName != "" && b.BankAccountHolder != "" && b.BankAccountNumber != "" && b.BankBranchCode != ""
}

func (c Config) Production() bool { return c.Env == "production" || c.Env == "staging" }

func Load() (Config, error) {
	c := Config{
		Env:               get("APP_ENV", "development"),
		HTTPAddr:          get("HTTP_ADDR", ":8080"),
		DatabaseURL:       os.Getenv("DATABASE_URL"),
		MigrateURL:        os.Getenv("MIGRATE_DATABASE_URL"),
		PublicURL:         strings.TrimRight(get("PUBLIC_URL", "http://localhost:3000"), "/"),
		AccessTokenTTL:    dur("ACCESS_TOKEN_TTL", 15*time.Minute),
		RefreshTokenTTL:   dur("REFRESH_TOKEN_TTL", 30*24*time.Hour),
		StorageDriver:     get("STORAGE_DRIVER", "local"),
		StorageDir:        get("STORAGE_DIR", "./var/documents"),
		S3Endpoint:        os.Getenv("S3_ENDPOINT"),
		S3Bucket:          os.Getenv("S3_BUCKET"),
		S3AccessKey:       os.Getenv("S3_ACCESS_KEY"),
		S3SecretKey:       os.Getenv("S3_SECRET_KEY"),
		S3UseSSL:          get("S3_USE_SSL", "true") == "true",
		S3Region:          get("S3_REGION", "af-south-1"),
		MaxUploadBytes:    int64(num("MAX_UPLOAD_BYTES", 20<<20)),
		TrustProxyHeader:  get("TRUST_PROXY", "false") == "true",
		AuthRatePerMin:    num("AUTH_RATE_PER_MIN", 20),
		AuthBurst:         num("AUTH_RATE_BURST", 10),
		SMTPHost:          os.Getenv("SMTP_HOST"),
		SMTPPort:          num("SMTP_PORT", 587),
		SMTPUsername:      os.Getenv("SMTP_USERNAME"),
		SMTPPassword:      os.Getenv("SMTP_PASSWORD"),
		MailFrom:          get("MAIL_FROM", "Mind your Business <no-reply@localhost>"),
		StoreSyncInterval: dur("STORE_SYNC_INTERVAL", 15*time.Minute),
	}
	c.Billing = Billing{
		SellerName:        get("BILLING_SELLER_NAME", "Mind your Business"),
		SellerAddress:     os.Getenv("BILLING_SELLER_ADDRESS"),
		SellerRegNumber:   os.Getenv("BILLING_SELLER_REGISTRATION_NUMBER"),
		SellerVATNumber:   os.Getenv("BILLING_VAT_NUMBER"),
		Email:             os.Getenv("BILLING_EMAIL"),
		BankName:          os.Getenv("BILLING_BANK_NAME"),
		BankAccountHolder: os.Getenv("BILLING_BANK_ACCOUNT_HOLDER"),
		BankAccountNumber: os.Getenv("BILLING_BANK_ACCOUNT_NUMBER"),
		BankBranchCode:    os.Getenv("BILLING_BANK_BRANCH_CODE"),
		BankAccountType:   os.Getenv("BILLING_BANK_ACCOUNT_TYPE"),
	}
	c.PrivacyEmail = get("PRIVACY_EMAIL", c.Billing.Email)
	features, err := ParseFeatures(os.Getenv("FEATURES"))
	if err != nil {
		return c, err
	}
	c.Features = features
	c.StoreAllowPrivateHosts = get("STORE_ALLOW_PRIVATE_HOSTS", "false") == "true"
	if c.StoreAllowPrivateHosts && c.Production() {
		return c, errors.New("STORE_ALLOW_PRIVATE_HOSTS must not be set in production")
	}
	c.CookieSecure = get("COOKIE_SECURE", strconv.FormatBool(c.Production())) == "true"
	if c.DatabaseURL == "" {
		return c, errors.New("DATABASE_URL is required")
	}
	if c.MigrateURL == "" {
		c.MigrateURL = c.DatabaseURL
	}
	secret := os.Getenv("APP_SECRET")
	key := os.Getenv("APP_ENCRYPTION_KEY")
	if c.Production() {
		if len(secret) < 32 {
			return c, errors.New("APP_SECRET must be at least 32 characters in production")
		}
		if key == "" {
			return c, errors.New("APP_ENCRYPTION_KEY is required in production")
		}
	}
	if secret == "" {
		secret = "development-only-secret-do-not-use-in-production"
	}
	c.AppSecret = []byte(secret)
	if key == "" {
		c.EncryptionKey = []byte("development-only-encryption-key!") // 32 bytes
	} else {
		k, err := base64.StdEncoding.DecodeString(key)
		if err != nil || len(k) != 32 {
			return c, fmt.Errorf("APP_ENCRYPTION_KEY must be 32 bytes, base64 encoded")
		}
		c.EncryptionKey = k
	}
	if c.StorageDriver == "s3" && (c.S3Endpoint == "" || c.S3Bucket == "") {
		return c, errors.New("S3_ENDPOINT and S3_BUCKET are required when STORAGE_DRIVER=s3")
	}
	return c, nil
}

func get(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

func dur(k string, def time.Duration) time.Duration {
	if v := os.Getenv(k); v != "" {
		if d, err := time.ParseDuration(v); err == nil {
			return d
		}
	}
	return def
}

func num(k string, def int) int {
	if v := os.Getenv(k); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return def
}
