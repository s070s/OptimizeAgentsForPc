# Security

Applies to: OWASP Cheat Sheet Series (checked 2026-11), RFC 8725, MDN CORS guide; tech-neutral unless a tech is named. Related: [architecture and APIs](architecture-api.md), [reliability and observability](reliability-observability.md), [testing](testing.md), [SQL](../databases/sql.md), [HTML and CSS](../full-stack/html-css.md), [ASP.NET Core](../full-stack/aspnet-core.md), [Node.js](../full-stack/node.md).

## Correctness
- Validate every input on the server, including data from internal APIs, queues and partners; client checks are only feedback. Without it, bypassing the browser bypasses the rule. [OWASP Input Validation](https://cheatsheetseries.owasp.org/cheatsheets/Input_Validation_Cheat_Sheet.html)
- Use allow-lists (what is accepted), reject the rest, and do not "clean" input by stripping characters. Cleaning changes meaning and is not escaping. [OWASP Input Validation](https://cheatsheetseries.owasp.org/cheatsheets/Input_Validation_Cheat_Sheet.html)
- Decode input once, per its protocol, before field checks, and never decode again downstream. Double decoding lets an encoded payload pass the check. [OWASP Input Validation](https://cheatsheetseries.owasp.org/cheatsheets/Input_Validation_Cheat_Sheet.html)
- Cap request size and parser limits (nesting depth, array lengths, string lengths) before buffering or parsing. A schema check after parsing cannot stop a parser that already ran out of memory. [OWASP Input Validation](https://cheatsheetseries.owasp.org/cheatsheets/Input_Validation_Cheat_Sheet.html)
- Regex validation must match the whole value, bound input length first, and use a non-backtracking engine or a match timeout; treat a timeout as invalid. Otherwise a crafted string causes ReDoS. [OWASP Input Validation](https://cheatsheetseries.owasp.org/cheatsheets/Input_Validation_Cheat_Sheet.html)
- Bind request bodies to dedicated input types (DTOs) with explicitly allowed fields; never bind straight onto domain or database entities, and do not rely on a block-list. Otherwise a caller sets `isAdmin` or `ownerId` (mass assignment). [OWASP Mass Assignment](https://cheatsheetseries.owasp.org/cheatsheets/Mass_Assignment_Cheat_Sheet.html)
- Return generic error messages to clients and keep stack traces and internal details in logs only. Details help an attacker map the system. [OWASP REST Security](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html)

## Performance
- Password hashing is deliberately slow: size the parameters to the OWASP minimums, not below, and move hashing off the request-critical event loop or thread where the runtime blocks. Too few iterations make offline cracking cheap. [OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- Rate-limit authentication and expensive endpoints and answer `429`; count failures per account, not only per IP. Without limits, credential stuffing and resource exhaustion go unchecked. [OWASP Authentication](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)
- Limit uploads by request size and, for archives, by size after decompression. Otherwise a small zip bomb fills the disk. [OWASP File Upload](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)
- Bound deserialization input: size, object-graph depth and array length. Unbounded graphs exhaust memory before any type check. [OWASP Deserialization](https://cheatsheetseries.owasp.org/cheatsheets/Deserialization_Cheat_Sheet.html)
- Entity expansion in XML needs its own limits; disabling external entities does not stop expansion attacks. [OWASP XXE Prevention](https://cheatsheetseries.owasp.org/cheatsheets/XML_External_Entity_Prevention_Cheat_Sheet.html)

## Security
### Injection and output
- SQL: bind every value with parameterized queries or prepared statements; never concatenate or escape-build queries. Concatenation lets input change the query structure. [OWASP SQL Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html)
- Identifiers and keywords (table, column, `ASC`/`DESC`) cannot be bound: map the user's choice to a fixed application-owned value from an allow-list. [OWASP SQL Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html)
- Stored procedures are not automatically safe; dynamic SQL inside them must be parameterized too. Give the app's DB account least privilege. [OWASP SQL Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html)
- OS commands: prefer a library API; otherwise hardcode the executable, pass each argument as a separate element, validate arguments with an allow-list, and use `--` where supported. A single shell string lets input add commands. [OWASP OS Command Injection Defense](https://cheatsheetseries.owasp.org/cheatsheets/OS_Command_Injection_Defense_Cheat_Sheet.html)
- Never pass untrusted input to `sh -c`, `cmd.exe` or `powershell.exe`; escaping alone still allows extra arguments. [OWASP OS Command Injection Defense](https://cheatsheetseries.owasp.org/cheatsheets/OS_Command_Injection_Defense_Cheat_Sheet.html)
- Path traversal: validate filenames after decoding, restrict characters and length, and reject leading and sequential periods; generate storage names yourself. User-chosen names reach files outside the target folder. [OWASP File Upload](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)
- XSS: encode output for its exact context (HTML body, quoted attribute, URL parameter, JavaScript string, CSS value); one encoder does not fit all. Wrong-context encoding stays exploitable. [OWASP XSS Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html)
- Write to text sinks (`textContent`, `createTextNode`, `setAttribute` with a fixed name); avoid `innerHTML`, `eval`, and string arguments to `setTimeout`. If HTML must render, sanitize with a maintained sanitizer and do not modify it afterwards. [OWASP XSS Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html)
- Framework escape hatches (`dangerouslySetInnerHTML`, `bypassSecurityTrustAs*`, `unsafeHTML`) disable auto-escaping; use only on sanitized data. [OWASP XSS Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html)
- URLs placed in `href` or `src` from input: allow only `http` and `https` schemes. A `javascript:` URL runs script on click. [OWASP XSS Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html)
- SSRF: accept an allow-listed host, not a full URL; fixed scheme, port and path; disable redirects; resolve DNS and check every returned IP before connecting. Rebinding and redirects bypass hostname-only checks. [OWASP SSRF Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)
- For arbitrary external targets block loopback, RFC1918, link-local and metadata ranges (169.254.169.254) and restrict egress at the network level; use IMDSv2 on AWS. Otherwise the server reads cloud credentials. [OWASP SSRF Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)
- Deserialization: use data-only formats (JSON, XML) for untrusted input; never unpickle (Python), use `BinaryFormatter` (.NET) or `unserialize` (PHP); `yaml.safe_load` for YAML. Native formats execute code via gadget classes. [OWASP Deserialization](https://cheatsheetseries.owasp.org/cheatsheets/Deserialization_Cheat_Sheet.html)
- Never let the payload choose the type: keep .NET `TypeNameHandling` at `None`; allow-list types. Checking the type after `Deserialize` is too late. [OWASP Deserialization](https://cheatsheetseries.owasp.org/cheatsheets/Deserialization_Cheat_Sheet.html)
- XML from untrusted sources: disable DTDs (or external entities and external DTD loading) and XInclude; fail closed if a setting is unsupported. Otherwise XXE reads local files and reaches internal hosts. [OWASP XXE Prevention](https://cheatsheetseries.owasp.org/cheatsheets/XML_External_Entity_Prevention_Cheat_Sheet.html)
- Log injection: use structured logs and neutralize CR, LF and delimiters in logged user values. Otherwise forged entries appear. [OWASP Logging](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)

### Secrets and cryptography
- Keep secrets out of source, config files, images and Docker `ENV`/`ARG`; inject them at runtime from a secrets manager or mounted file. Anything committed must be treated as leaked. [OWASP Secrets Management](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html)
- Rotate secrets, scope each to the identities that need it, and use short-lived credentials in CI/CD; pipeline output must not print them. A restart does not revoke a stolen secret. [OWASP Secrets Management](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html)
- Never log passwords, access tokens, keys, session ids, connection strings or card data; mask or hash them. Logs are widely readable. [OWASP Logging](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)
- Do not build your own cryptography; use AES (128-bit minimum, 256 preferred) in an authenticated mode (GCM) and RSA with OAEP, at least 2048 bits. Home-made schemes and ECB leak structure. [OWASP Cryptographic Storage](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html)
- Generate keys, IVs, session ids and reset tokens with a CSPRNG (`secrets`, `crypto.randomBytes`); general PRNGs and version-1 UUIDs are predictable. [OWASP Cryptographic Storage](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html)
- Never reuse an IV or nonce with the same key, and stay within the mode's message-size and operation limits. Reuse in GCM breaks confidentiality and integrity. [OWASP Cryptographic Storage](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html)
- Store data-encryption keys encrypted by a separate key-encryption key, apart from the data; no hard-coded keys. [OWASP Cryptographic Storage](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html)
- Transport: default to TLS 1.3, allow TLS 1.2 for compatibility, disable TLS 1.0/1.1 and SSLv2/3; certificates must match the FQDN and use SHA-256. Older protocols are downgradable. [OWASP Transport Layer Security](https://cheatsheetseries.owasp.org/cheatsheets/Transport_Layer_Security_Cheat_Sheet.html)

### Authentication and sessions
- Hash passwords with Argon2id (m=19456 KiB, t=2, p=1 minimum); scrypt N=2^17, r=8, p=1 if unavailable; bcrypt work factor 10+ for legacy; PBKDF2-HMAC-SHA256 600,000+ only when FIPS is required. Fast hashes (SHA-256, MD5) are crackable at billions per second. [OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- bcrypt reads at most 72 bytes: enforce that limit or pre-handle input explicitly. Longer passwords are silently truncated. [OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- A pepper, if used, lives in a vault or HSM apart from the database; it is defense in depth, not a replacement for a slow hash. [OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- Password policy: minimum 15 characters (8 with MFA), accept at least 64, allow all Unicode and spaces, no composition rules or forced periodic changes, screen against breached lists. Composition rules push predictable passwords. [OWASP Authentication](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)
- Login, reset and registration return the same message, status code and timing whether the account exists or not. Differences enumerate accounts. [OWASP Authentication](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)
- Session ids: at least 64 bits of CSPRNG entropy (128 when self-built), fully random, accepted only if the server issued them. Guessable ids allow hijacking. [OWASP Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- Session cookies: `Secure`, `HttpOnly`, explicit `SameSite`, `__Host-` prefix (no `Domain`, `Path=/`); never `SameSite=None` without `Secure`. [OWASP Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- Regenerate the session id at login and on every privilege change, destroying the old one. Otherwise session fixation works. [OWASP Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- Enforce idle and absolute timeouts server-side; logout invalidates the session on the server, not only the cookie. A copied cookie stays valid otherwise. [OWASP Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- Do not keep session tokens or credentials in `localStorage` or `sessionStorage`; any script on the origin reads them. [OWASP Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- JWT: the verifier fixes the allowed algorithms (each key used with exactly one), rejects `none`, and validates `iss`, `aud` and expiry. Trusting the token's own `alg` header allows forgery. [RFC 8725 sections 3.1, 3.2, 3.8, 3.9](https://www.rfc-editor.org/rfc/rfc8725)
- A human-memorable password must not be the HS256 key; give different JWT kinds from one issuer mutually exclusive validation (separate keys or `typ`). Otherwise one token type is replayed as another. [RFC 8725 sections 3.5, 3.11, 3.12](https://www.rfc-editor.org/rfc/rfc8725)

### Authorization, CSRF, CORS, headers
- Check authorization on every request on the server, centrally (middleware or filter), deny by default; client checks are UX only. One missed endpoint exposes the resource. [OWASP Authorization](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)
- IDOR: verify the caller may access the specific object ID on every request; hidden or random IDs do not replace the check. [OWASP Authorization](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)
- Pagination tokens and signed links grant no authorization; check access on each request. [Google AIP-158](https://google.aip.dev/158)
- CSRF: no state change on GET; require a synchronizer token (or signed double-submit token) or a custom header on state-changing requests, and verify `Origin`. Cookie-authenticated forms are otherwise forgeable cross-site. [OWASP CSRF Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- `SameSite` is defense in depth, not a CSRF fix: `Lax` still sends cookies on cross-site top-level GET navigations. [OWASP CSRF Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- CORS: with credentials, `Access-Control-Allow-Origin` must be one explicit origin from an allow-list, never `*`, and the response sends `Vary: Origin`. Reflecting any origin hands data to any site. [MDN CORS](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS)
- Do not match origins with permissive subdomain regexes; compare the full origin string. `example.org.attacker.com` passes loose patterns. [OWASP CSRF Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- Send `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload` (check preload requirements first), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`. [OWASP HTTP Headers](https://cheatsheetseries.owasp.org/cheatsheets/HTTP_Headers_Cheat_Sheet.html)
- Restrict framing with CSP `frame-ancestors` (`'none'` or `'self'`; ignored in a meta tag); do not set `X-XSS-Protection`. [OWASP CSP](https://cheatsheetseries.owasp.org/cheatsheets/Content_Security_Policy_Cheat_Sheet.html)
- Strict CSP: per-response random nonce, `script-src 'nonce-...' 'strict-dynamic'; object-src 'none'; base-uri 'none'`; avoid `unsafe-inline`. CSP is defense in depth, not the XSS fix. [OWASP CSP](https://cheatsheetseries.owasp.org/cheatsheets/Content_Security_Policy_Cheat_Sheet.html)
- Responses with sensitive or per-user data: `Cache-Control: no-store` (`no-cache` still allows storage). [OWASP HTTP Headers](https://cheatsheetseries.owasp.org/cheatsheets/HTTP_Headers_Cheat_Sheet.html)
- Never put tokens, passwords or API keys in URLs; logs and referrers capture them. Serve APIs over HTTPS only. [OWASP REST Security](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html)

### Uploads and dependencies
- Uploads: extension allow-list checked after decoding, reject `:` in names, rename to an application-generated name, never trust client `Content-Type`. [OWASP File Upload](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)
- Store uploads outside the webroot or on another host, disable per-directory config overrides (`.htaccess`, `web.config`), scan for malware, re-encode images and strip metadata. [OWASP File Upload](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)
- Run automated dependency analysis (for example npm audit, OWASP Dependency-Check, Trivy) from the start of the project; fix at the direct dependency. Known-vulnerable libraries are the cheapest entry point. [OWASP Vulnerable Dependency Management](https://cheatsheetseries.owasp.org/cheatsheets/Vulnerable_Dependency_Management_Cheat_Sheet.html)
- Suppress an alert only per CVE after tests verify the patch; a version bump alone is not proof, and backported fixes keep old version numbers. [OWASP Vulnerable Dependency Management](https://cheatsheetseries.owasp.org/cheatsheets/Vulnerable_Dependency_Management_Cheat_Sheet.html)

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| Query returns all rows / SQL syntax error on a quote | Critical | String-built SQL | Bind parameters; allow-list identifiers |
| Alert box or foreign script runs from user text | Critical | Unencoded output or `innerHTML` | Context encoding, text sinks, sanitizer |
| Server fetches `169.254.169.254` or internal hosts | Critical | SSRF via user URL, redirects or DNS rebinding | Allow-list host, resolve and check IPs, no redirects, egress rules |
| Remote code execution on deserialize | Critical | Native format or type chosen by the payload | Data-only format, type allow-list, signed input |
| `Access-Control-Allow-Origin` wildcard "not allowed with credentials" | Medium | `*` with `credentials: include` | Echo one allow-listed origin, add `Vary: Origin` |
| User A reads user B's record by changing `/orders/123` | Critical | Missing object-level authorization (IDOR) | Check ownership per request |
| Logged-in session survives logout or password change | High | Cookie deleted client-side only; no regeneration | Server-side invalidation; regenerate id |
| JWT accepted with `alg: none` or wrong key type | Critical | Verifier trusts the token header | Pin algorithms per key; validate `iss`/`aud` |
| Secret found in git history or logs | Critical | Committed or logged credential | Rotate first, then remove; inject at runtime |
| Passwords cracked quickly after DB leak | Critical | Fast or unsalted hash | Argon2id with OWASP parameters |
| Uploaded `.php`/`.html` served and executed | Critical | Extension and location unchecked | Allow-list, generated names, store outside webroot |
| Forged cross-site POST succeeds | Critical | No CSRF token, state change on GET | Token or custom header plus `Origin` check |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| Escaping quotes by hand for SQL | Parameterized queries | Escaping is bypass-prone ([source](https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html)) |
| Deny-list of bad URLs or IP ranges only | Allow-list hosts; check resolved IPs | Deny-lists are bypass-prone ([source](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)) |
| Stripping `<script>` from input | Output encoding or a maintained sanitizer | Filters lack context ([source](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html)) |
| Hiding admin buttons in the UI | Server-side checks on each request | Client checks are bypassed ([source](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)) |
| Secrets in `.env` committed or Docker `ENV` | Secrets manager or mounted file | Image layers and repos leak ([source](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html)) |
| Session token in `localStorage` | `HttpOnly` `Secure` cookie | Script on the origin can read storage ([source](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)) |
| Binding request JSON to the entity | Input DTO with allowed fields | Mass assignment ([source](https://cheatsheetseries.owasp.org/cheatsheets/Mass_Assignment_Cheat_Sheet.html)) |
| Different "user not found" and "bad password" messages | One generic message | Account enumeration ([source](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)) |
| Homemade crypto or ECB mode | Vetted library, AES-GCM | Custom schemes fail ([source](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html)) |
| `X-XSS-Protection` header | Strict CSP | Header is deprecated ([source](https://cheatsheetseries.owasp.org/cheatsheets/HTTP_Headers_Cheat_Sheet.html)) |
| Trusting uploaded `Content-Type` | Server-side type check, re-encode | Header is spoofable ([source](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)) |

## Edge cases
- Functional: reset flows say "if the address exists, an email was sent" for both cases; lockout must not let an attacker lock out other users permanently (allow recovery via reset). [OWASP Authentication](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)
- Functional: Unicode normalization, if applied for comparison, uses one policy before validation, storage and comparison; normalization is not sanitization. [OWASP Input Validation](https://cheatsheetseries.owasp.org/cheatsheets/Input_Validation_Cheat_Sheet.html)
- Functional: a validated filename with an allowed extension still may hold unsafe content; NTFS alternate data streams use `:` in names. [OWASP File Upload](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)
- Non-functional: URLs passed to command-line tools may add extra transfers even after `--`; validate the URL itself. [OWASP OS Command Injection Defense](https://cheatsheetseries.owasp.org/cheatsheets/OS_Command_Injection_Defense_Cheat_Sheet.html)
- Non-functional: a long HSTS `max-age` locks users out if the certificate lapses; check preload requirements first. [OWASP HTTP Headers](https://cheatsheetseries.owasp.org/cheatsheets/HTTP_Headers_Cheat_Sheet.html)
- Non-functional: client-side CSRF (JavaScript building requests from URL input) bypasses tokens and `SameSite`; validate those inputs. [OWASP CSRF Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- Non-functional: .NET XML classes are safe by default, but a custom non-null `XmlResolver` reintroduces XXE. [OWASP XXE Prevention](https://cheatsheetseries.owasp.org/cheatsheets/XML_External_Entity_Prevention_Cheat_Sheet.html)
- UX/UI: do not block paste into password fields or silently truncate passwords; allow 64+ characters. [OWASP Authentication](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)
- Architecture: rotating a pepper requires resetting affected users' passwords, so plan its storage and rotation before first use. [OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- Architecture: legacy TLS clients go on an isolated endpoint without sensitive data, not on the main one. [OWASP Transport Layer Security](https://cheatsheetseries.owasp.org/cheatsheets/Transport_Layer_Security_Cheat_Sheet.html)

## Verify
- Dependencies: `npm audit`, `trivy fs .`, `grype .`, OWASP Dependency-Check, or the project's Renovate/Dependabot alerts; fail CI on high severity.
- Static analysis: Semgrep (SSRF, injection and crypto rules), CodeQL, language analyzers (Roslyn security analyzers, `bandit` for Python, `eslint-plugin-security`).
- Secrets: a scanner such as gitleaks or trufflehog over the repository and history.
- Headers and TLS: `curl -sI <url>` against the header list above; a TLS scanner for protocol versions.
- Tests: add negative cases per endpoint (other user's ID, missing token, forged `Origin`, oversize body, `..` in names, `alg: none` token); see [testing](testing.md).
