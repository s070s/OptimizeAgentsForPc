# ASP.NET Core

Applies to: ASP.NET Core 10 (.NET 10); version notes inline. Related: [C# and .NET](../software/csharp-dotnet.md), [Entity Framework Core](../databases/ef-core.md), [security](../cross-cutting/security.md), [architecture and APIs](../cross-cutting/architecture-api.md), [reliability and observability](../cross-cutting/reliability-observability.md), [concurrency](../cross-cutting/concurrency.md), [performance](../cross-cutting/performance.md), [testing](../cross-cutting/testing.md)

## Correctness
- Middleware order is request order and reverse response order; order is critical for security. Start with exception handling, then HSTS, HTTPS redirection, static files. [Middleware][middleware]
- `UseCors`, `UseAuthentication`, `UseAuthorization` must appear in this order; with endpoint routing, `UseRouting` comes before them. [Middleware][middleware]
- Put `UseExceptionHandler` first so it catches exceptions from everything after it; use the developer exception page only in `Development`. [Handle errors](https://learn.microsoft.com/aspnet/core/fundamentals/error-handling?view=aspnetcore-10.0#developer-exception-page)
- `UseExceptionHandler()` with no arguments throws at startup unless an error path, `AddProblemDetails()`, or a fallback handler is configured. [Handle errors][handle-errors]
- An `IExceptionHandler` that returns `true` must write the full response including the status code; otherwise the client gets 404. [Handle errors][handle-errors]
- Behind a reverse proxy, `UseForwardedHeaders` must come first so scheme, host and client IP are restored before other middleware reads them. [Kestrel security](https://learn.microsoft.com/aspnet/core/fundamentals/servers/kestrel/security-considerations?view=aspnetcore-10.0#security-middleware)
- `UseRateLimiter` goes after `UseRouting` when endpoint-specific limits (`[EnableRateLimiting]`, `RequireRateLimiting`) are used. [Middleware][middleware]
- `UseOutputCache` goes after `UseCors`, `UseRouting`, `UseAuthentication` and `UseAuthorization`; before them it can serve cached content to the wrong user. [Output caching][output-caching]
- `UseCors` must run before `UseResponseCaching`, or cached responses lack CORS headers. [Middleware][middleware]
- `UseCors()` with no default policy and no `RequireCors`/`[EnableCors]` enables CORS for nothing. [CORS][cors]
- Do not resolve a scoped service from a singleton (captive dependency): it behaves as a singleton and keeps stale per-request state. Create a scope with `IServiceScopeFactory`. [Service lifetimes][service-lifetimes]
- Hosted services and `BackgroundService` are singletons: inject `IServiceScopeFactory` and create a scope per unit of work to use scoped services such as `DbContext`. [DI overview](https://learn.microsoft.com/dotnet/core/extensions/dependency-injection/overview#scope-scenarios)
- Scope validation (on by default in `Development`) throws "Cannot consume scoped service 'Bar' from singleton 'Foo'"; enable it in all environments with `ValidateScopes = true`. [Web Host][web-host]
- Do not call `BuildServiceProvider` while registering services and do not use the service locator; use overloads that receive `IServiceProvider`. [DI guidelines][di-guidelines]
- A singleton must be thread-safe, because one instance serves all requests. [DI guidelines][di-guidelines]
- Bind configuration to typed options and validate at startup: `.ValidateDataAnnotations().ValidateOnStart()`; otherwise validation runs on first use. [Options pattern][options-pattern]
- Pick the options interface by lifetime: `IOptions<T>` is a singleton and never reloads; `IOptionsSnapshot<T>` is scoped (cannot go into a singleton); `IOptionsMonitor<T>` is a singleton with change notifications. [Options pattern](https://learn.microsoft.com/aspnet/core/fundamentals/configuration/options?view=aspnetcore-10.0#options-interfaces)
- User secrets load after `appsettings*.json`, so they override it; environment variables override earlier sources; use `__` as the hierarchy separator (`:` fails on some shells). [Safe storage](https://learn.microsoft.com/aspnet/core/security/app-secrets?view=aspnetcore-10.0#work-with-environment-variables)
- `[ApiController]` returns 400 `ValidationProblemDetails` automatically for invalid model state; do not add a manual `ModelState.IsValid` check there. [Web APIs](https://learn.microsoft.com/aspnet/core/web-api/?view=aspnetcore-10.0#automatic-http-400-responses)
- In MVC/Razor Pages without `[ApiController]`, check `ModelState.IsValid` before any state-changing work. [Model validation](https://learn.microsoft.com/aspnet/core/mvc/models/validation?view=aspnetcore-10.0)
- Minimal APIs validate only after `builder.Services.AddValidation()` (.NET 10); without it, invalid input reaches the handler and no error is logged. [Validation][validation]
- `AddValidation` does not reject unknown JSON properties; set `JsonSerializerOptions.UnmappedMemberHandling = Disallow` to reject them. [Validation][validation]
- Return errors as RFC 9457 problem details: `AddProblemDetails()` plus `UseExceptionHandler()`/`UseStatusCodePages()`; in controllers use `Problem()`/`ValidationProblem()`. [Handle API errors][handle-api-errors]
- Do not mark the error-handler action with an HTTP method attribute such as `[HttpGet]`; it blocks other verbs from reaching it. [Handle API errors](https://learn.microsoft.com/aspnet/core/fundamentals/error-handling-api?view=aspnetcore-10.0#exception-handler)
- Minimal API bad-request binding failures throw only when `ThrowOnBadRequest` is true (default in `Development` only); in other environments they write 400 directly, bypassing handlers. [Handle API errors][handle-api-errors]
- Persist Data Protection keys outside the process in containers, web farms and slots; unpersisted keys are lost on restart and every cookie/token/antiforgery value stops decrypting. [Key management](https://learn.microsoft.com/aspnet/core/security/data-protection/configuration/default-settings?view=aspnetcore-10.0#key-management)
- Do not delete a Data Protection key from the key ring; all data protected by it becomes permanently unreadable. Revoke instead. [Key management](https://learn.microsoft.com/aspnet/core/security/data-protection/implementation/key-management?view=aspnetcore-10.0)
- Antiforgery middleware validates every method except GET, HEAD, OPTIONS and TRACE (in minimal APIs only on endpoints that bind form data); validate other requests with `IAntiforgery.ValidateRequestAsync`. [Antiforgery][antiforgery]
- Endpoints with `IFormFile` parameters require antiforgery services and middleware or they fail (.NET 8+). [Breaking change](https://learn.microsoft.com/aspnet/core/breaking-changes/8/antiforgery-checks?view=aspnetcore-10.0#recommended-action)
- Call `AddRateLimiter` (not `Configure<RateLimiterOptions>`) before `UseRateLimiter`; since .NET 8 the middleware throws without it. [Breaking change](https://learn.microsoft.com/aspnet/core/breaking-changes/8/addratelimiter-requirement?view=aspnetcore-10.0)
- Rate limiting counts per app instance; in multi-instance deployments limits are not shared. [Rate limiting](https://learn.microsoft.com/aspnet/core/performance/rate-limit?view=aspnetcore-10.0#use-rate-limiting-middleware)
- Separate liveness (`Predicate = _ => false`, no dependency checks) from readiness (tagged dependency checks) health endpoints. [Health checks][health-checks]
- Output caching stores only 200 GET/HEAD responses without cookies and not for authenticated requests by default. [Output caching](https://learn.microsoft.com/aspnet/core/performance/caching/output?view=aspnetcore-10.0#work-with-the-default-output-caching-policy)
- `HttpContext` is not thread-safe and must not outlive the request; copy needed values before background work. [HttpContext](https://learn.microsoft.com/aspnet/core/fundamentals/http-context?view=aspnetcore-10.0#access-httpcontext-from-a-background-thread)
- Integration tests: `WebApplicationFactory<Program>` hosts the app in-memory; replace registrations in `ConfigureWebHost`/`ConfigureServices`, which runs after `Program.cs`. [Integration tests](https://learn.microsoft.com/aspnet/core/test/integration-tests?view=aspnetcore-10.0#customize-webapplicationfactory)
- In tests that supply configuration, pass `args` to `WebApplication.CreateBuilder(args)` or `ConfigureHostConfiguration` values are ignored. [Integration tests](https://learn.microsoft.com/aspnet/core/test/integration-tests?view=aspnetcore-10.0#customize-the-%60webapplicationfactory%60-with-test-configurations)

## Performance
- Async all the way: do not call `Task.Wait`/`.Result`, take locks on hot paths, or wrap sync work in `Task.Run` and await it; blocking causes thread-pool starvation. [Best practices][best-practices]
- Read request bodies and forms asynchronously (`ReadFormAsync`, `ReadToEndAsync`); Kestrel does not support synchronous reads, so sync reads become sync-over-async. [Best practices](https://learn.microsoft.com/aspnet/core/fundamentals/best-practices?view=aspnetcore-10.0#avoid-synchronous-read-or-write-on-httprequest-httpresponse-body)
- Page large collections; unbounded results cause high memory use, GC and slow responses. [Best practices][best-practices-2]
- Return `IAsyncEnumerable<T>` or materialize with `ToListAsync` first; returning a lazy `IEnumerable<T>` makes the serializer enumerate synchronously. [Best practices][best-practices-2]
- `IOptionsSnapshot<T>` is recomputed every request; use `IOptions<T>` or `IOptionsMonitor<T>` when reload per request is not needed. [Options pattern](https://learn.microsoft.com/aspnet/core/fundamentals/configuration/options?view=aspnetcore-10.0#use-%60ioptionssnapshot%60-to-read-updated-data)
- Prefer output caching for server-controlled caching; response caching obeys client `Cache-Control: no-cache` and rarely helps UI apps. [Caching overview](https://learn.microsoft.com/aspnet/core/performance/caching/overview?view=aspnetcore-10.0#output-caching)
- Output caching locks per entry to prevent cache stampede; set `VaryByQuery`/`VaryByHeader` so keys cover everything the response depends on. [Output caching](https://learn.microsoft.com/aspnet/core/performance/caching/output?view=aspnetcore-10.0#specify-the-cache-key)
- Use `[LoggerMessage]` source generation; avoid string interpolation in log calls (built even when the level is off). [Logging for libraries](https://learn.microsoft.com/dotnet/core/extensions/logging/library-guidance#prefer-source-generated-logging)
- Avoid `IHttpContextAccessor`; it relies on `AsyncLocal` and adds cost to async calls. Pass needed data explicitly. [HttpContext](https://learn.microsoft.com/aspnet/core/fundamentals/use-http-context?view=aspnetcore-10.0#httpcontext-isn't-thread-safe)

## Security
- Put no secrets in source or `appsettings.json`; use user-secrets (development only, not encrypted), environment variables, or a vault such as Azure Key Vault in production. [Safe storage](https://learn.microsoft.com/aspnet/core/security/app-secrets?view=aspnetcore-10.0)
- Do not use production secrets in development or test; keep them outside the project tree so they cannot be committed. [Configuration](https://learn.microsoft.com/aspnet/core/fundamentals/configuration/?view=aspnetcore-10.0#security-and-user-secrets)
- Enable HSTS and HTTPS redirection outside `Development`; HSTS belongs after the exception handler. [Middleware][middleware]
- Do not serve sensitive error information (stack traces) to clients; use the developer page only in `Development`. [Handle errors](https://learn.microsoft.com/aspnet/core/fundamentals/error-handling?view=aspnetcore-10.0#exception-handler-lambda)
- Do not call `.DisableAntiforgery()` on browser-accessible cookie-authenticated or form endpoints; only on endpoints not callable cross-site (bearer tokens, internal). [Antiforgery][antiforgery]
- When enabling antiforgery middleware manually, run it after authentication and authorization so form data is not read for unauthenticated users. [Antiforgery][antiforgery]
- `HttpMethodOverrideMiddleware` before antiforgery lets a POST become a GET and skip validation; place it after antiforgery. [Antiforgery][antiforgery]
- Explicit key location disables key encryption at rest; add an explicit mechanism (DPAPI, X.509, Key Vault) in production. [Key storage providers](https://learn.microsoft.com/aspnet/core/security/data-protection/implementation/key-storage-providers?view=aspnetcore-10.0)
- Identity defaults: password of 6+ chars with upper, lower, digit, symbol; lockout of 5 minutes after 5 failures, counted only when sign-in passes `lockoutOnFailure: true` (the scaffolded login passes `false`); email confirmation off. Set options after `AddIdentity`/`AddDefaultIdentity`. [Configure Identity][configure-identity]
- `RequireUniqueEmail` is false by default; set it when email identifies users, or two accounts can share an address. [Configure Identity][configure-identity]
- Rate-limit by user or IP partition, not one global counter, or one client uses the entire limit. [Rate limiting](https://learn.microsoft.com/aspnet/core/performance/rate-limit?view=aspnetcore-10.0#rate-limiting-partitions)
- Health endpoints: use `RequireAuthorization`/`RequireHost` as needed; `Host`-based filtering can be spoofed, so combine with authorization or host filtering. [Health checks](https://learn.microsoft.com/aspnet/core/host-and-deploy/health-checks?view=aspnetcore-10.0#use-health-checks-routing)
- Kestrel default `MaxRequestBodySize` is 30,000,000 bytes (about 28.6 MB); lower it for APIs without uploads and raise per endpoint with `[RequestSizeLimit]`. [Kestrel security](https://learn.microsoft.com/aspnet/core/fundamentals/servers/kestrel/security-considerations?view=aspnetcore-10.0#configurable-limits)
- Keep Kestrel timeouts and minimum data rates (header timeout 30 s, 240 bytes/s) on; `null` disables slow-client protection. [Kestrel security][kestrel-security]
- Never serve per-user data from a shared cache: output cache only after auth middleware, and vary by every identity-dependent input. [Output caching][output-caching]

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| `Cannot consume scoped service 'Bar' from singleton 'Foo'` | High | Captive dependency | Make the consumer scoped or use `IServiceScopeFactory` |
| Stale or shared per-user data across requests | Critical | Scoped service captured by a singleton; cache without identity in key | Scope per request; correct cache order and key |
| Users logged out and antiforgery/cookie errors after restart or deploy | High | Data Protection keys not persisted or not shared | Persist keys to shared storage, protect at rest |
| `InvalidOperationException: An error occurred when configuring the exception handler middleware. Either the 'ExceptionHandlingPath' or the 'ExceptionHandler' property must be set` | Medium | `UseExceptionHandler()` without a fallback | Add path, `AddProblemDetails()` or lambda |
| `Unable to find the required services. Please add all the required services by calling 'IServiceCollection.AddRateLimiter'` | Medium | `UseRateLimiter` without `AddRateLimiter` | Call `AddRateLimiter` |
| 404 from an error handler | Medium | `IExceptionHandler` returned `true` without writing a response | Set status code and body |
| Invalid minimal API input reaches handler | High | `AddValidation()` missing or type not discovered | Register validation; test with invalid input |
| Cross-origin call has no CORS headers | Medium | `UseCors` after caching/ before routing, or no policy | Fix order; define a default or named policy |
| Thread-pool starvation, high latency under load | High | `.Result`, `.Wait()`, sync body reads | Async I/O end to end |
| `NullReferenceException` on `HttpContext` in background code | High | `HttpContext` used after request ended | Copy data first |
| Form POST rejected / 400 on antiforgery | Medium | Missing or invalid antiforgery token | Send token; register antiforgery services |
| Request over ~28.6 MB fails | Medium | Default `MaxRequestBodySize` | Raise per endpoint deliberately |
| Wrong content cached for another user | Critical | `UseOutputCache` before auth or key lacks identity | Order after auth; vary by identity |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| Injecting scoped services into a singleton | `IServiceScopeFactory` | Captive dependency |
| `BuildServiceProvider()` in `ConfigureServices` | `IServiceProvider` overloads | Documented anti-pattern |
| Service locator (`GetService` in code) | Constructor injection | Hidden dependencies |
| Secrets in `appsettings.json` | User-secrets / env / vault | Source control leaks |
| `IOptionsSnapshot<T>` everywhere | `IOptions<T>` or `IOptionsMonitor<T>` | Per-request recompute |
| Manual `ModelState.IsValid` in `[ApiController]` | Rely on automatic 400 | Dead code, inconsistent shape |
| `BadRequest(ModelState)` | `ValidationProblem()` | Keeps problem-details shape |
| `Task.Run` around sync code in an action | Async API end to end | No benefit, extra scheduling |
| Fire-and-forget with `HttpContext` | Hosted service with copied data | Context is gone |
| `.DisableAntiforgery()` to silence an error | Send the token | CSRF exposure |
| One global rate limit | Partitioned limiter | One client starves others |
| Single `/health` that checks everything for liveness | Separate live and ready endpoints | Restarts due to a dependency outage |

## Edge cases
- Functional: GET, HEAD, OPTIONS and TRACE are never validated by antiforgery; a state-changing endpoint with cookie auth must not use them. [Antiforgery][antiforgery]
- Functional: `DisableCors` does not disable CORS enabled via `RequireCors` endpoint routing. [CORS][cors]
- Functional: Deployment slots do not share a Data Protection key ring; swapping logs users out unless an external key store is used. [Key management](https://learn.microsoft.com/aspnet/core/security/data-protection/configuration/default-settings?view=aspnetcore-10.0)
- Functional: Identity options must be set after `AddIdentity`/`AddDefaultIdentity`, and `ConfigureApplicationCookie` after them. [Configure Identity](https://learn.microsoft.com/aspnet/core/security/authentication/identity-configuration?view=aspnetcore-10.0)
- Functional: Scaffolded Identity UI has its own `[StringLength]` on passwords; update it when `PasswordOptions` change. [Scaffold Identity](https://learn.microsoft.com/aspnet/core/security/authentication/scaffold-identity?view=aspnetcore-10.0#password-configuration)
- Non-functional: Revoking a Data Protection key does not take effect on other running instances until they refresh their key ring (about 24 h) or restart. [Key management](https://learn.microsoft.com/aspnet/core/security/data-protection/implementation/key-management?view=aspnetcore-10.0#automatic-key-ring-refresh)
- Non-functional: Behind IIS the request size limit is set by IIS (`maxAllowedContentLength`); both it and `IISServerOptions.MaxRequestBodySize` apply in-process. [File uploads](https://learn.microsoft.com/aspnet/core/mvc/models/file-uploads?view=aspnetcore-10.0#server-and-app-configuration)
- Non-functional: `MinResponseDataRate` is less effective on HTTP/2 and HTTP/3 because of transport buffering. [Kestrel security][kestrel-security]
- Non-functional: Disposable transient services resolved from the root provider are held until shutdown (memory leak). [DI guidelines][di-guidelines]
- UX/UI: `DefaultProblemDetailsWriter` supports only JSON/problem+json/wildcard `Accept`; other types hit the fallback. [Handle API errors][handle-api-errors]
- UX/UI: Status code pages are not typically useful in production; do not rely on `UseStatusCodePages` default text for end users. [Handle errors](https://learn.microsoft.com/aspnet/core/fundamentals/error-handling?view=aspnetcore-10.0#usestatuscodepages)
- Architecture: `WebApplicationFactory.CreateClient()` follows redirects and keeps cookies; set `AllowAutoRedirect = false` to assert the first response. [Integration tests](https://learn.microsoft.com/aspnet/core/test/integration-tests?view=aspnetcore-10.0#client-options)
- Architecture: data-access (EF Core) and `DbContext` scoping: see [Entity Framework Core](../databases/ef-core.md); a `DbContext` is registered scoped. [Service lifetimes][service-lifetimes]

## Verify
- Build and run in `Development` so scope validation throws on captive dependencies; set `ValidateScopes = true` in tests for all environments. [Web Host][web-host]
- Startup validation: `ValidateOnStart` on every options class so misconfiguration fails at boot. [Options pattern][options-pattern]
- Integration tests with `WebApplicationFactory<Program>` for pipeline order, auth, validation, problem-details shape and CORS headers. [Integration tests](https://learn.microsoft.com/aspnet/core/test/integration-tests?view=aspnetcore-10.0)
- Analyzers: CA1848 (use `LoggerMessage`), plus the rules in [C# and .NET](../software/csharp-dotnet.md). [CA1848](https://learn.microsoft.com/dotnet/fundamentals/code-analysis/quality-rules/ca1848)
- Thread-pool starvation: profile with PerfView and look for threads frequently added to the pool. [Best practices][best-practices]
- Probe `/health/ready` and `/health/live` separately and confirm liveness does not run dependency checks. [Health checks][health-checks]

[middleware]: https://learn.microsoft.com/aspnet/core/fundamentals/middleware/?view=aspnetcore-10.0#middleware-order
[handle-errors]: https://learn.microsoft.com/aspnet/core/fundamentals/error-handling?view=aspnetcore-10.0#iexceptionhandler
[output-caching]: https://learn.microsoft.com/aspnet/core/performance/caching/output?view=aspnetcore-10.0#add-the-middleware-to-the-app
[cors]: https://learn.microsoft.com/aspnet/core/security/cors?view=aspnetcore-10.0#usecors-and-usestaticfiles-order
[service-lifetimes]: https://learn.microsoft.com/dotnet/core/extensions/dependency-injection/service-lifetimes#scoped
[web-host]: https://learn.microsoft.com/aspnet/core/fundamentals/host/web-host?view=aspnetcore-10.0#configure-scope-validation
[di-guidelines]: https://learn.microsoft.com/dotnet/core/extensions/dependency-injection/guidelines#recommendations
[options-pattern]: https://learn.microsoft.com/aspnet/core/fundamentals/configuration/options?view=aspnetcore-10.0#class-level-validation-with-%60ivalidatableobject%60
[validation]: https://learn.microsoft.com/aspnet/core/fundamentals/validation?view=aspnetcore-10.0#register-validation-services
[handle-api-errors]: https://learn.microsoft.com/aspnet/core/fundamentals/error-handling-api?view=aspnetcore-10.0#problem-details
[antiforgery]: https://learn.microsoft.com/aspnet/core/security/anti-request-forgery?view=aspnetcore-10.0#antiforgery-with-minimal-apis
[health-checks]: https://learn.microsoft.com/aspnet/core/host-and-deploy/health-checks?view=aspnetcore-10.0#separate-readiness-and-liveness-probes
[best-practices]: https://learn.microsoft.com/aspnet/core/fundamentals/best-practices?view=aspnetcore-10.0#avoid-blocking-calls
[best-practices-2]: https://learn.microsoft.com/aspnet/core/fundamentals/best-practices?view=aspnetcore-10.0#return-large-collections-across-multiple-smaller-pages
[configure-identity]: https://learn.microsoft.com/aspnet/core/security/authentication/identity-configuration?view=aspnetcore-10.0#identity-options
[kestrel-security]: https://learn.microsoft.com/aspnet/core/fundamentals/servers/kestrel/security-considerations?view=aspnetcore-10.0#timeouts-and-data-rate-limits
