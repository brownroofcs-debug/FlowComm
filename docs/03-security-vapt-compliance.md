# Security, VAPT & Compliance Baseline

## Controls Implemented
- **OWASP ASVS / Top 10**: Zod schema validation on every write route, Drizzle parameterized queries, security headers (`X-Content-Type-Options`, `Referrer-Policy`, `HSTS`, `Permissions-Policy`), memory-only token handling, and server-side RBAC on every route.
- **CERT-In Readiness**: All timestamps stored in UTC (`withTimezone: true`) and displayed in `Asia/Kolkata`. `audit_logs` records an append-only SHA-256 hash chain (`prev_hash`) with sensitive fields (`password`, `token`, `secret`, `apiKey`, `phone`, `prompt`) redacted.
- **DPDP / PII Minimization**: Default **180-day** retention per tenant (admin-configurable in `Platform Admin -> Tenants & Retention`). `POST /api/admin/retention/run` purges expired call records and recordings. Phone numbers are masked (`+91 ••••••4210`) unless the user has `view_unmasked_phone`.
- **TOTP 2FA**: Built-in RFC 6238 authenticator setup (`/api/auth/totp/setup`, `/api/auth/totp/verify`) + `/api/auth/sign-out-everywhere` session version invalidation.
