# Architecture and APIs

Applies to: HTTP semantics RFC 9110 and RFC 9111, RFC 3339, RFC 8259, RFC 9457, Unicode UAX #15, Twelve-Factor config; only objective, spec-backed rules. Related: [security](security.md), [concurrency](concurrency.md), [reliability and observability](reliability-observability.md), [performance](performance.md), [testing](testing.md), [ASP.NET Core](../full-stack/aspnet-core.md).

## Correctness
### HTTP methods and status codes
- GET, HEAD, OPTIONS and TRACE are safe (read-only); PUT, DELETE and the safe methods are idempotent; POST and PATCH are neither. A client may auto-retry only idempotent requests, so a retried POST can duplicate. [RFC 9110 sections 9.2.1, 9.2.2](https://www.rfc-editor.org/rfc/rfc9110)
- Never change state on GET (crawlers, prefetch and CSRF all issue GETs). [OWASP CSRF Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- Do not send content in GET requests unless the server said it supports it; it has no generally defined meaning. [RFC 9110 section 9.3.1](https://www.rfc-editor.org/rfc/rfc9110)
- PUT replaces the whole target representation: `201` when it creates, `200` or `204` when it modifies. Use PATCH for partial change. [RFC 9110 section 9.3.4](https://www.rfc-editor.org/rfc/rfc9110)
- PATCH must apply entirely or not at all; advertise supported patch media types with `Accept-Patch` and return `415` for others. A half-applied patch corrupts state. [RFC 5789](https://www.rfc-editor.org/rfc/rfc5789)
- DELETE: `202` if not yet done, `204` if done with nothing to say, `200` if done with a status representation. [RFC 9110 section 9.3.5](https://www.rfc-editor.org/rfc/rfc9110)
- `201 Created` identifies the new resource in `Location` (or the target URI). Clients cannot find it otherwise. [RFC 9110 section 15.3.2](https://www.rfc-editor.org/rfc/rfc9110)
- `204` and `304` carry no content or trailers; `304` repeats `ETag`, `Date`, `Content-Location` and `Vary` of the `200`. [RFC 9110 sections 15.3.5, 15.4.5](https://www.rfc-editor.org/rfc/rfc9110)
- `401` means missing or invalid credentials and must carry `WWW-Authenticate`; `403` means understood but refused (a server may use `404` to hide existence). Swapping them breaks clients' auth flows. [RFC 9110 sections 15.5.2, 15.5.4](https://www.rfc-editor.org/rfc/rfc9110)
- `405` must carry `Allow`; an unknown method gets `501`; unsupported request `Content-Type` gets `415`; `406` only when no acceptable format exists and no default. [RFC 9110 sections 9.1, 15.5.6](https://www.rfc-editor.org/rfc/rfc9110)
- `409` for a conflict with current resource state, with enough detail to resolve it; `400` for malformed syntax or framing. [RFC 9110 sections 15.5.1, 15.5.10](https://www.rfc-editor.org/rfc/rfc9110)
- `429` for rate limiting, optionally with `Retry-After`; `428` when the server requires a conditional request. Neither response may be cached. [RFC 6585](https://www.rfc-editor.org/rfc/rfc6585)
- Lost-update protection: send `If-Match` with a strong `ETag` on PUT, PATCH and DELETE; a failed precondition returns `412`. Without it the last writer silently wins. [RFC 9110 section 13.1.1](https://www.rfc-editor.org/rfc/rfc9110)
- Create-only PUT uses `If-None-Match: *` so it cannot overwrite an existing resource. [RFC 9110 section 13.1.2](https://www.rfc-editor.org/rfc/rfc9110)
- Error bodies use `application/problem+json` with optional members `type` (default `about:blank`), `title`, `status`, `detail`, `instance`; `status`, if present, must equal the HTTP status. Clients must ignore unknown extension members. [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457)
- Problem `detail` helps the client fix the request and must not expose stack traces or internals; clients must not parse it. [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457)

### Data formats and encoding
- Exchange JSON as UTF-8 without a BOM; JSON text may be any value, and duplicate object names give unpredictable results, so never emit them. [RFC 8259 sections 2, 4, 8.1](https://www.rfc-editor.org/rfc/rfc8259)
- JSON numbers interoperate as IEEE 754 doubles: integers beyond +/-(2^53-1) lose precision in JavaScript and similar parsers. Send such IDs and large amounts as strings. [RFC 8259 section 6](https://www.rfc-editor.org/rfc/rfc8259)
- Exact decimals (money) must not rely on JSON numbers: parsers may limit range and precision, so carry them as strings. [RFC 8259 section 6](https://www.rfc-editor.org/rfc/rfc8259)
- Timestamps use RFC 3339 `date-time`: `YYYY-MM-DDTHH:MM:SS[.fraction]` plus `Z` or a numeric offset, uppercase `T`, four-digit year, every field mandatory. Offset-less values are ambiguous. [RFC 3339 section 5.6](https://www.rfc-editor.org/rfc/rfc3339)
- Per RFC 9557 (updates RFC 3339): `Z` = UTC with the local offset unknown; `+00:00` = local time is UTC; `-00:00` is deprecated, same meaning as `Z`. A seconds value of 60 is legal only at a leap second. [RFC 9557](https://www.rfc-editor.org/rfc/rfc9557)
- Store and exchange instants in UTC; a calendar date without time is a plain `full-date`, not a midnight timestamp (zone shifts change the day). See time rules in [reliability and observability](reliability-observability.md). [RFC 3339 section 5.6](https://www.rfc-editor.org/rfc/rfc3339)
- Percent-encode URI data as UTF-8 octets (`%C3%80`), uppercase hex, `%` itself as `%25`; encode components before assembly and decode only once. Double decoding changes meaning and opens bypasses. [RFC 3986 sections 2.1, 2.5](https://www.rfc-editor.org/rfc/rfc3986)
- Compare strings (usernames, keys, identifiers) after normalizing both to the same Unicode form, bytewise; NFC is the general-purpose form, NFKC/NFKD erase distinctions and fit only restricted identifiers. Unnormalized equal-looking text compares unequal. [Unicode UAX #15](https://unicode.org/reports/tr15/)
- Concatenating two normalized strings may not be normalized; renormalize after joining. [Unicode UAX #15](https://unicode.org/reports/tr15/)

## Performance
- Cache with explicit freshness: `Cache-Control: max-age=<s>` beats `Expires`; without explicit freshness caches may apply heuristic freshness (about 10% of the `Last-Modified` age). [RFC 9111 sections 4.2.1, 4.2.2](https://www.rfc-editor.org/rfc/rfc9111)
- `no-store` forbids storing at all; `no-cache` allows storing but requires revalidation before reuse. Using `no-cache` for secrets stores them. [RFC 9111 sections 5.2.2.4, 5.2.2.5](https://www.rfc-editor.org/rfc/rfc9111)
- `private` keeps a response out of shared caches (it controls where, not the confidentiality of content); `public` lets a shared cache store responses that would otherwise be refused. [RFC 9111 sections 5.2.2.7, 5.2.2.9](https://www.rfc-editor.org/rfc/rfc9111)
- Name every request header that changes the response in `Vary`; `Vary: *` never matches. A missing `Vary` serves one user's variant to another. [RFC 9111 section 4.1](https://www.rfc-editor.org/rfc/rfc9111)
- Validate with `ETag` and `If-None-Match` (weak comparison, `304`) for cached GETs; `If-Match` needs strong comparison. [RFC 9110 sections 13.1.1, 13.1.2](https://www.rfc-editor.org/rfc/rfc9110)
- A non-error response to an unsafe method (POST, PUT, DELETE) invalidates cached entries for that URI. [RFC 9111 section 4.4](https://www.rfc-editor.org/rfc/rfc9111)
- `must-revalidate` only where a stale reuse would be incorrect; a disconnected cache must then answer with an error such as `504`. [RFC 9111 section 5.2.2.2](https://www.rfc-editor.org/rfc/rfc9111)

## Security
- Serve APIs over HTTPS only, validate request `Content-Type`, and keep tokens and keys out of URLs. Logs and referrers capture URLs. [OWASP REST Security](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html)
- Check authorization per method and per resource; reject unpermitted methods with `405`. [OWASP REST Security](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html)
- Validate every request body against a schema and close the object shape (`additionalProperties: false`, or `unevaluatedProperties: false` with `allOf`); bind only allowed fields. Unknown fields otherwise reach storage. [JSON Schema objects](https://json-schema.org/understanding-json-schema/reference/object), [OWASP Mass Assignment](https://cheatsheetseries.owasp.org/cheatsheets/Mass_Assignment_Cheat_Sheet.html)
- Pagination tokens must be opaque and URL-safe and grant no authorization; check access on every page request. [Google AIP-158](https://google.aip.dev/158)
- Config and credentials stay out of code: the test is whether the codebase could be published now without leaking credentials. See [security](security.md). [Twelve-Factor config](https://12factor.net/config)
- Sensitive responses: `Cache-Control: no-store`. [OWASP HTTP Headers](https://cheatsheetseries.owasp.org/cheatsheets/HTTP_Headers_Cheat_Sheet.html)

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| Duplicate records after a network retry | High | Non-idempotent POST retried | Make the operation idempotent (PUT with client-chosen id, or de-duplication); see [concurrency](concurrency.md) |
| Concurrent edit overwrites another user's change | High | No `If-Match` / version check | Strong `ETag`, `If-Match`, return `412` (or `428` to require it) |
| Large ID or amount changes by 1 in the browser | High | Integer above 2^53-1 parsed as double | Send as string |
| Same name matches in one system, not another | Medium | Different Unicode normalization forms | Normalize to one form (NFC) before compare and store |
| Timestamp shifts by hours across clients | High | No offset or local time stored | RFC 3339 with `Z` or offset; store UTC |
| A user receives another user's or origin's cached response | High | Missing `Vary` on a header that changes the response | Add `Vary` for each varying request header |
| Client breaks after a deploy | High | Removed or renamed field, new required request field, changed type | Additive changes only inside one major version (see below) |
| `405` without `Allow`, `401` without `WWW-Authenticate` | Medium | Spec-required header omitted | Add the header |
| Mojibake (`Ã©`) in payloads | Medium | Mixed encodings or BOM | UTF-8 everywhere, no BOM, declare charset |
| Items repeated or skipped across pages | High | Position-based paging over data that changes | Opaque cursor token; keep all other arguments unchanged between pages ([AIP-158](https://google.aip.dev/158)) |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| GET endpoints that mutate | POST/PUT/PATCH/DELETE | Safe methods are prefetched and retried ([source](https://www.rfc-editor.org/rfc/rfc9110)) |
| `200` with `{"error": ...}` | Correct 4xx/5xx plus problem+json | Generic clients and caches read the status ([source](https://www.rfc-editor.org/rfc/rfc9457)) |
| Offset-less local timestamps | RFC 3339 with offset or `Z` | Ambiguous instants ([source](https://www.rfc-editor.org/rfc/rfc3339)) |
| 64-bit integers as JSON numbers | Strings for values above 2^53-1 | Precision loss ([source](https://www.rfc-editor.org/rfc/rfc8259)) |
| `no-cache` to mean "never store" | `no-store` | `no-cache` stores ([source](https://www.rfc-editor.org/rfc/rfc9111)) |
| Parsing `detail` or error text in clients | Branch on `type` / status | Text may change or be localized ([source](https://www.rfc-editor.org/rfc/rfc9457)) |
| Config in constants or per-env named groups in code | One variable per setting, set per deploy | Groups multiply with deploys ([source](https://12factor.net/config)) |
| Parsable page tokens (base64 offsets) | Opaque tokens | Clients depend on internals ([source](https://google.aip.dev/158)) |
| Decoding input twice | Decode once per protocol | Bypass and corruption ([source](https://www.rfc-editor.org/rfc/rfc3986)) |

## Edge cases
- Functional: a successful PUT response must not carry `ETag` or `Last-Modified` unless the content was stored without transformation. [RFC 9110 section 9.3.4](https://www.rfc-editor.org/rfc/rfc9110)
- Functional: a request header field larger than the server accepts gets a 4xx; clients must handle it. [RFC 9110 section 5.4](https://www.rfc-editor.org/rfc/rfc9110)
- Functional: a JSON `null` property is not the same as a missing one; schemas must say which is allowed. [JSON Schema objects](https://json-schema.org/understanding-json-schema/reference/object)
- Functional: pagination `page_size` defaults and caps are documented; above the cap is reduced, negative is an error; a page may be shorter than requested; an empty next-token alone signals the end. [Google AIP-158](https://google.aip.dev/158)
- Functional: changing arguments between pages is an error; pagination must exist from the first version of a list endpoint. [Google AIP-158](https://google.aip.dev/158)
- Non-functional: backward compatibility within one major version allows adding methods, fields and enum values; new required request fields, removals, renames, type changes and changed defaults are breaking. [Google AIP-180](https://google.aip.dev/180)
- Non-functional: response enums gain new values, so clients must tolerate unknown values. [Google AIP-180](https://google.aip.dev/180)
- Non-functional: announce retirement with `Sunset` (an HTTP-date, a hint not a guarantee) and a `rel="sunset"` link at decommission time. [RFC 8594](https://www.rfc-editor.org/rfc/rfc8594)
- Non-functional: `Link` relation types are lowercase registered names; `rel="next"` and `previous` come from the IANA registry, not RFC 8288. [RFC 8288](https://www.rfc-editor.org/rfc/rfc8288)
- Non-functional: `Retry-After` on `429` tells clients how long to wait; honor it in client retries (see [reliability and observability](reliability-observability.md)). [RFC 6585](https://www.rfc-editor.org/rfc/rfc6585)
- UX/UI: error `title` stays constant per problem type except for localization; put occurrence data in `detail`. [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457)
- Architecture: separate config from code and set each variable per deploy (secrets by injection), so the same build runs in every environment. [Twelve-Factor config](https://12factor.net/config)
- Architecture: internal wiring that never differs between deploys is code, not config. [Twelve-Factor config](https://12factor.net/config)
- Architecture: a resource's name must not change, and its valid name formats stay fixed within a major version. [Google AIP-180](https://google.aip.dev/180)

## Verify
- Contract: validate requests and responses against the OpenAPI/JSON Schema in CI; diff the schema between releases with a breaking-change checker (for example `oasdiff`).
- HTTP behavior: `curl -si <url>` and check status, `Allow`, `WWW-Authenticate`, `Cache-Control`, `ETag`, `Vary`, `Location`, `Content-Type`.
- Conditional requests: replay with `If-None-Match` (expect `304`) and a stale `If-Match` (expect `412`).
- Encoding: round-trip tests with non-ASCII, combining characters, 2^53+1 integers, offsets and leap-second strings.
- Pagination: insert and delete rows between page fetches and assert no duplicates or gaps.
- Config: start the app with each environment's variables only and confirm no code path reads environment names.
