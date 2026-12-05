# 0007. The browser talks only to the web origin; sessions in HttpOnly cookies

Status: accepted

## Context

Tokens in browser storage are readable by any script that runs on the page. Cross-origin APIs need CORS and third-party cookie handling that browsers keep restricting.

## Decision

- The Next.js server proxies `/api/*` to the Go API, so the browser sees one origin. The API is not published outside the private network in the reference deployment.
- Sign-in returns two HttpOnly, Secure cookies: a 15-minute access token (`SameSite=Lax`) and a 30-day refresh token (`SameSite=Strict`) that rotates on every use. Presenting a refresh token twice revokes the session and records a security event.
- Cookie-authenticated writes must carry an `X-Requested-With` header, which a cross-site form cannot set, so cross-site request forgery is not possible; the API rejects them otherwise. API clients may instead send a bearer token, which browsers never attach on their own.
- Passwords are hashed with Argon2id. Two-factor sign-in uses TOTP with encrypted seeds (AES-256-GCM). Auth endpoints are rate limited per IP, other endpoints per user.

## Consequences

- No token is ever readable by page scripts.
- Rewrites are resolved when the web app is built, so the API address is a build argument of the web image (`API_URL`, default `http://api:8080`).
- Cookies are Secure by default. Browsers accept Secure cookies on `http://localhost`, so local use works; any other plain-HTTP host needs TLS or `COOKIE_SECURE=false`.
