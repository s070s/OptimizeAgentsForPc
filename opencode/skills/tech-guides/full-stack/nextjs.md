# Next.js

Applies to: Next.js 16 App Router (docs pages dated Aug-Oct 2026), React 19.2 features bundled with it, Node.js 20.9+ minimum. Caching rules marked "With Cache Components" hold only when `next.config` sets `cacheComponents: true` (opt-in in 16); check it first. Without it the previous model applies (not covered here): `fetch` and `GET` handlers are uncached by default, route segment config (`dynamic`, `revalidate`) and `unstable_cache` control caching, and `'use cache'` needs the flag. Related: [React](react.md), [HTML and CSS](html-css.md), [TypeScript and JavaScript](../software/typescript-javascript.md), [Node.js](node.md), [security](../cross-cutting/security.md), [performance](../cross-cutting/performance.md), [UX, UI and accessibility](../cross-cutting/ux-ui-accessibility.md)

## Correctness
- Layouts and pages are Server Components by default; add `'use client'` only to files that need state, event handlers, Effects or browser APIs. [Server and Client Components](https://nextjs.org/docs/app/getting-started/server-and-client-components)
- `'use client'` marks a boundary: the file, everything it imports and the components it renders directly go into the client bundle; Server Components passed as `children` or props stay on the server. [Server and Client Components](https://nextjs.org/docs/app/getting-started/server-and-client-components)
- Props passed from a Server to a Client Component must be serializable by React; functions and class instances cannot cross (Server Functions excepted). [Server and Client Components](https://nextjs.org/docs/app/getting-started/server-and-client-components)
- React context does not work in Server Components; create a Client Component provider that renders `children` and place it as deep as possible. [Server and Client Components](https://nextjs.org/docs/app/getting-started/server-and-client-components)
- A third-party component that uses client-only features but lacks `'use client'` fails in a Server Component; re-export it from your own `'use client'` file. [Server and Client Components](https://nextjs.org/docs/app/getting-started/server-and-client-components)
- `metadata` and `generateMetadata` are supported only in Server Components. [Metadata](https://nextjs.org/docs/app/getting-started/metadata-and-og-images)
- `cookies()`, `headers()`, `draftMode()`, `params` and `searchParams` are async since 15 and synchronous access is removed in 16; `await` them (`const { slug } = await params`). [Upgrade to 16](https://nextjs.org/docs/app/guides/upgrading/version-16)
- The same async change applies to the `params`/`id` of `opengraph-image`, `twitter-image`, `icon`, `apple-icon` and the `id` of `sitemap` (a `Promise<string>`, convert with `Number`). [Upgrade to 16](https://nextjs.org/docs/app/guides/upgrading/version-16)
- `npx next typegen` generates global `PageProps`, `LayoutProps` and `RouteContext` helpers for typed async params. [Upgrade to 16](https://nextjs.org/docs/app/guides/upgrading/version-16)
- `middleware.ts` is renamed `proxy.ts` with an exported `proxy` function in 16; `proxy` runs on the Node.js runtime and the `runtime` option is not available there (the `edge` runtime stays on deprecated `middleware`). [Upgrade to 16](https://nextjs.org/docs/app/guides/upgrading/version-16)
- Without a `matcher`, the proxy runs on every request, static files and images included; exclude `_next/static`, `_next/image` and assets so auth redirects do not break CSS/JS. [proxy.js](https://nextjs.org/docs/app/api-reference/file-conventions/proxy)
- `matcher` values must be constants so they can be analyzed at build time; variables are ignored. [proxy.js](https://nextjs.org/docs/app/api-reference/file-conventions/proxy)
- Do not rely on shared modules or globals in proxy; it runs separately from render code, pass data on with headers, cookies, rewrites, redirects or the URL. [proxy.js](https://nextjs.org/docs/app/api-reference/file-conventions/proxy)
- Server Functions are not separate routes in the proxy chain: they are POSTs to the route that uses them, so a matcher that skips that path also skips the proxy for the action. [proxy.js](https://nextjs.org/docs/app/api-reference/file-conventions/proxy)
- With Cache Components, `'use cache'` caches the return value of an async function or component; arguments and captured values become part of the cache key. [Caching](https://nextjs.org/docs/app/getting-started/caching)
- With Cache Components, a `'use cache'` without `cacheLife(...)` uses the `default` profile; call `cacheLife` when the data needs other freshness. [Caching](https://nextjs.org/docs/app/getting-started/caching)
- With Cache Components, data that must be fresh per request is not cached: render it inside `<Suspense>` with a fallback, and the fallback ships in the static shell. [Caching](https://nextjs.org/docs/app/getting-started/caching)
- With Cache Components, runtime data (`cookies`, `headers`, `searchParams`, dynamic `params`) must be read inside a `<Suspense>` boundary or the dev overlay reports a blocking route. [Caching](https://nextjs.org/docs/app/getting-started/caching)
- With Cache Components, extract runtime values (cookie, header, `searchParams`) outside the cached function and pass them as arguments, which makes them part of the cache key; `'use cache: private'` is the variant that reads them directly and caches in the browser only. [Caching](https://nextjs.org/docs/app/getting-started/caching)
- With Cache Components, `Math.random()`, `Date.now()` and `crypto.randomUUID()` need explicit handling: `await connection()` inside `<Suspense>` for a per-request value, or cache the result to share one value. [Caching](https://nextjs.org/docs/app/getting-started/caching)
- With Cache Components, by default a cached result lives in a per-instance in-memory store that is ephemeral on serverless; `'use cache: remote'` stores entries in the remote handler the platform or `cacheHandlers` config provides. [Caching](https://nextjs.org/docs/app/getting-started/caching)
- With Cache Components, cache entries are scoped to one deployment (the key includes the build id); a new deploy starts with an empty cache. [Caching](https://nextjs.org/docs/app/getting-started/caching)
- `revalidateTag(tag)` with one argument is deprecated in 16 and a TypeScript error; pass a profile (`revalidateTag('posts', 'max')`) for stale-while-revalidate. [Upgrade to 16](https://nextjs.org/docs/app/guides/upgrading/version-16)
- `updateTag(tag)` (Server Actions only) expires and refreshes in the same request for read-your-writes; `refresh()` refreshes the client router but does not revalidate tagged data. [Upgrade to 16](https://nextjs.org/docs/app/guides/upgrading/version-16)
- `cacheLife` and `cacheTag` are stable in 16: import them without the `unstable_` prefix. [Upgrade to 16](https://nextjs.org/docs/app/guides/upgrading/version-16)
- `experimental.dynamicIO`, `experimental.useCache` and `experimental_ppr` are removed; use top-level `cacheComponents`. Enabling it is not a rename and can surface build errors for uncached data outside `<Suspense>`. [Upgrade to 16](https://nextjs.org/docs/app/guides/upgrading/version-16)
- `redirect()` throws a framework control-flow exception, so code after it never runs: call `revalidatePath`/`revalidateTag` before it. [Mutating data](https://nextjs.org/docs/app/getting-started/mutating-data)
- Setting or deleting a cookie in a Server Action re-renders the current page and layouts so the UI reflects it. [Mutating data](https://nextjs.org/docs/app/getting-started/mutating-data)
- Never mutate during render (set cookies, revalidate, log out); Next.js blocks cookie setting and revalidation in render, use Server Actions. [Data security](https://nextjs.org/docs/app/guides/data-security)
- Route Handler `context.params` is a Promise; `GET` handlers have been dynamic by default since 15, and with Cache Components they follow the prerendering model of pages. [route.js](https://nextjs.org/docs/app/api-reference/file-conventions/route)
- A `route.ts` handler uses Web `Request`/`Response`; `headers()` from `next/headers` is read-only, set response headers on the returned `Response`. [route.js](https://nextjs.org/docs/app/api-reference/file-conventions/route)
- All parallel route slots need an explicit `default.js` in 16 or the build fails. [Upgrade to 16](https://nextjs.org/docs/app/guides/upgrading/version-16)
- Turbopack is the default for `next dev` and `next build` in 16; a custom `webpack` config makes `next build` fail unless you pass `--webpack` or migrate it. `next lint` is removed; run ESLint or Biome directly. [Upgrade to 16](https://nextjs.org/docs/app/guides/upgrading/version-16)
- `generateMetadata` and the page often need the same data: wrap the loader in React `cache()` so it runs once per request. [Metadata](https://nextjs.org/docs/app/getting-started/metadata-and-og-images)
- Metadata streams for dynamic pages but is blocking for bots and crawlers detected by user agent (configurable with `htmlLimitedBots`). [Metadata](https://nextjs.org/docs/app/getting-started/metadata-and-og-images)
- Use `next/image`: statically imported images get `width`/`height` automatically; remote images need explicit `width` and `height` (or `fill`) to avoid layout shift. [Image optimization](https://nextjs.org/docs/app/getting-started/images)
- Remote images must match `images.remotePatterns` (protocol, hostname, port, pathname); `images.domains` is deprecated. [Upgrade to 16](https://nextjs.org/docs/app/guides/upgrading/version-16)
- In 16, `images.qualities` defaults to `[75]` (other `q` values are coerced, unsupported direct `/_next/image?q=` requests return 400), `minimumCacheTTL` defaults to 4 hours, `imageSizes` drops 16, and local-IP optimization and more than 3 redirects are blocked. [Upgrade to 16](https://nextjs.org/docs/app/guides/upgrading/version-16)
- Local images with a query string need `images.localPatterns.search`. [Upgrade to 16](https://nextjs.org/docs/app/guides/upgrading/version-16)
- Load fonts with `next/font`; they are self-hosted and served from your domain with no browser requests to Google, and a non-variable font needs an explicit `weight`. [Fonts](https://nextjs.org/docs/app/getting-started/fonts)
- Fonts are scoped to where they are applied; set the font on the root layout to apply it app-wide. [Fonts](https://nextjs.org/docs/app/getting-started/fonts)
- Environment variables are server-only unless prefixed `NEXT_PUBLIC_`; those are inlined into the JS bundle at `next build` and frozen afterwards. [Environment variables](https://nextjs.org/docs/app/guides/environment-variables)
- Dynamic lookups are not inlined: `process.env[name]` and `const env = process.env; env.NEXT_PUBLIC_X` stay undefined in the browser. [Environment variables](https://nextjs.org/docs/app/guides/environment-variables)
- For values read at runtime on the server, call `await connection()` first (or use another request-time API) before reading `process.env`. [Environment variables](https://nextjs.org/docs/app/guides/environment-variables)
- Load order: `process.env`, then `.env.$(NODE_ENV).local`, `.env.local` (not read when `NODE_ENV=test`), `.env.$(NODE_ENV)`, `.env`; with a `src/` folder the files stay in the project root. [Environment variables](https://nextjs.org/docs/app/guides/environment-variables)
- `serverRuntimeConfig` and `publicRuntimeConfig` are removed in 16; use environment variables. [Upgrade to 16](https://nextjs.org/docs/app/guides/upgrading/version-16)

## Performance
- Keep `'use client'` on small interactive leaf components rather than whole layouts; every client import grows the shipped JavaScript. [Server and Client Components](https://nextjs.org/docs/app/getting-started/server-and-client-components)
- With Cache Components, await runtime data as deep in the tree as possible (pass the `params` promise down) so the rest of the page stays in the prerendered static shell. [Caching](https://nextjs.org/docs/app/getting-started/caching)
- Use `React.cache` to share one fetch between components and `generateMetadata` within a request. [Metadata](https://nextjs.org/docs/app/getting-started/metadata-and-og-images)
- `<Image>` serves correctly sized modern formats, lazy-loads by default and reserves space; use it instead of raw `<img>` for content images. [Image optimization](https://nextjs.org/docs/app/getting-started/images)
- With Cache Components, a remote cache (`'use cache: remote'`) costs a network round trip and pays off only with a high hit rate. [Caching](https://nextjs.org/docs/app/getting-started/caching)
- The v16 build output no longer shows `size` and `First Load JS`; measure real routes with Lighthouse or field Core Web Vitals. [Upgrade to 16](https://nextjs.org/docs/app/guides/upgrading/version-16)
- `reactCompiler: true` is stable but off by default and increases dev and build time (Babel); enable it deliberately. [Upgrade to 16](https://nextjs.org/docs/app/guides/upgrading/version-16)
- The proxy runs before every matched request, so narrow its `matcher` to the paths that need it. [proxy.js](https://nextjs.org/docs/app/api-reference/file-conventions/proxy)
- Broader rules: [performance](../cross-cutting/performance.md) and [HTML and CSS](html-css.md) for Core Web Vitals.

## Security
- A Server Function is a public HTTP endpoint (reachable by direct POST even if no page uses it): authenticate and authorize inside every one. [Mutating data](https://nextjs.org/docs/app/getting-started/mutating-data)
- A page-level auth check does not cover a Server Action defined in that page; re-check inside the action. [Data security](https://nextjs.org/docs/app/guides/data-security)
- Check authorization on the specific resource (ownership), not only that a user is logged in, to prevent IDOR. [Data security](https://nextjs.org/docs/app/guides/data-security)
- Validate all arguments, `FormData`, URL params, headers and `searchParams` inside the action; never trust values from the client, such as `isAdmin=true` in `searchParams`. [Data security](https://nextjs.org/docs/app/guides/data-security)
- Return only what the UI needs from an action; return values are serialized to the client, so raw database rows can leak fields. [Data security](https://nextjs.org/docs/app/guides/data-security)
- Variables captured by an inline Server Action closure are sent to the client encrypted; do not rely on that encryption alone for secrets. [Data security](https://nextjs.org/docs/app/guides/data-security)
- When self-hosting on several servers, set `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` (base64, 16, 24 or 32 bytes decoded) so every instance uses the same key. [Data security](https://nextjs.org/docs/app/guides/data-security)
- Server Actions compare `Origin` with `Host`/`X-Forwarded-Host` as CSRF protection; behind a proxy with a different host list the allowed origins in `serverActions.allowedOrigins`. [Data security](https://nextjs.org/docs/app/guides/data-security)
- Only `NEXT_PUBLIC_` variables reach the client; unprefixed ones are replaced with an empty string. Never put a secret in a `NEXT_PUBLIC_` variable. [Server and Client Components](https://nextjs.org/docs/app/getting-started/server-and-client-components)
- Mark server-only modules with `import 'server-only'` so importing them from a Client Component is a build error. [Server and Client Components](https://nextjs.org/docs/app/getting-started/server-and-client-components)
- Use a Data Access Layer that runs only on the server, authorizes, and returns minimal DTOs; read `process.env` secrets only there. [Data security](https://nextjs.org/docs/app/guides/data-security)
- Do not pass whole database records to Client Component props; the whole object is sent to the browser. [Data security](https://nextjs.org/docs/app/guides/data-security)
- Treat `proxy.ts` and `route.ts` as high-power code and audit them; do not use the proxy as the only authorization layer. [Data security](https://nextjs.org/docs/app/guides/data-security)
- `images.dangerouslyAllowLocalIP` removes an SSRF guard; enable it only on private networks. [Upgrade to 16](https://nextjs.org/docs/app/guides/upgrading/version-16)
- Do not commit `.env*` files; `create-next-app` adds them to `.gitignore`. [Environment variables](https://nextjs.org/docs/app/guides/environment-variables)
- General injection, authn/authz and secrets rules: [security](../cross-cutting/security.md).

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| Hydration error: "Hydration failed because the server rendered HTML didn't match the client" (React 18: "Text content does not match server-rendered HTML") | High | Nested invalid HTML (`<p>` in `<p>`, `<div>` in `<p>`, `<a>` in `<a>`), `typeof window` or `localStorage` or `Date` in render, extensions, CDN auto-minify, iOS auto-linking | Render the same on both, switch in an Effect, `suppressHydrationWarning` as a last resort |
| Build/dev error about a missing `<Suspense>` / "blocking route" | Medium | Uncached data or runtime API outside a Suspense boundary under Cache Components | Wrap in `<Suspense>`, cache with `'use cache'`, or move the read lower |
| Synchronous access to `params`/`cookies()` errors | High | Next 15 compatibility shim removed in 16 | `await` them, run the `next-async-request-api` codemod |
| TypeScript error on `revalidateTag('x')` | Medium | One-argument form deprecated in 16 | `revalidateTag('x', 'max')` or `updateTag` in an action |
| Build fails because a `webpack` config exists | Medium | Turbopack is the default builder in 16 | `--webpack`, `--turbopack`, or migrate the config |
| Build fails: slot has no `default.js` | Medium | Parallel routes need explicit defaults in 16 | Add `default.js` returning `null` or `notFound()` |
| Module not found: `fs` in the client bundle | Medium | Server-only code imported by a Client Component | Move to a server module with `import 'server-only'` |
| `process.env.X` is `undefined` in the browser | Medium | No `NEXT_PUBLIC_` prefix, dynamic lookup, or changed after build | Prefix, static reference, set at build time |
| Image `/_next/image` returns 400 | Medium | `q` not in `images.qualities`, host not in `remotePatterns`, local IP blocked | Allow the value or pattern deliberately |
| Edge runtime config fails in `proxy.ts` | Medium | `runtime` option unavailable in proxy | Remove it; use `middleware` if edge is required |
| Unauthorized user changes data via a form action | Critical | Auth only on the page, none in the Server Action | Authenticate and authorize inside the action |
| Secret visible in page source or JS bundle | Critical | Secret read in a Client Component, prop leak, or `NEXT_PUBLIC_` prefix | Server-only DAL, minimal DTOs, `server-only` |
| Stale page after a mutation | High | No revalidation, or `refresh()` used where tags need `updateTag`/`revalidateTag` | `revalidatePath`/`updateTag` in the action |
| Action code after `redirect()` never runs | High | `redirect` throws | Revalidate before redirecting |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| `'use client'` at the top of the layout | Leaf-level Client Components | Smaller bundle |
| Page-only `if (!user) redirect()` guarding an action | Auth check inside the action | Actions are direct POST endpoints |
| Trusting `searchParams` or hidden fields for permissions | Re-derive from session on the server | Client controls them |
| Returning a DB row from an action | Return a small DTO | Field leakage |
| `middleware.ts` in a new 16 project | `proxy.ts` / `proxy()` | Deprecated name |
| `process.env[name]` for public variables | Literal `process.env.NEXT_PUBLIC_X` | Not inlined otherwise |
| Reading `cookies()` at the page root of a prerenderable route | Read inside a Suspense child | Keeps the static shell (Cache Components) |
| `Math.random()` in a cached component | `connection()` + Suspense, or cache on purpose | Cache Components flags it (Cache Components) |
| `<img>` for content images | `next/image` | Sizing, formats, layout shift |
| `images.domains` | `images.remotePatterns` | Deprecated, less strict |
| Fetching the same record in `generateMetadata` and the page | `React.cache` loader | Duplicate queries |
| Mutations during render (`if (searchParams.logout) cookies().delete`) | Server Action via form | Blocked by Next.js and unsafe |

## Edge cases
- Functional: Client Components also run on the server during prerendering; browser-only code in them still needs guards. [Data security](https://nextjs.org/docs/app/guides/data-security)
- Functional: RSC requests have Flight headers stripped before they reach the proxy; custom `fetch`-based rewrites must forward them or use `NextResponse.rewrite`. [proxy.js](https://nextjs.org/docs/app/api-reference/file-conventions/proxy)
- Functional: the proxy still runs for `_next/data` routes even when a negative matcher excludes them. [proxy.js](https://nextjs.org/docs/app/api-reference/file-conventions/proxy)
- Functional: server actions are dispatched one at a time by the client; do parallel work inside one action or in a Route Handler. [Mutating data](https://nextjs.org/docs/app/getting-started/mutating-data)
- Functional: forms using Server Actions in Server Components work before JavaScript loads; in Client Components submissions queue until hydration. [Mutating data](https://nextjs.org/docs/app/getting-started/mutating-data)
- Non-functional (performance): With Cache Components, a cached component gated behind request data is not in the static shell and, in memory, may re-run per request on serverless. [Caching](https://nextjs.org/docs/app/getting-started/caching)
- Non-functional (performance): prefetching with `<Link prefetch={true}>` costs one server invocation per prefetchable link. [Caching](https://nextjs.org/docs/app/getting-started/caching)
- Non-functional (reliability): `next dev` and `next build` use separate output directories in 16, and a lockfile blocks a second `next dev`/`next build` on the same project. [Upgrade to 16](https://nextjs.org/docs/app/guides/upgrading/version-16)
- Non-functional (security): `NEXT_PUBLIC_` values are frozen at build; one Docker image promoted across environments carries the build-time value. [Environment variables](https://nextjs.org/docs/app/guides/environment-variables)
- UX/UI: with `scroll-behavior: smooth` on `<html>`, 16 no longer overrides it during navigation; add `data-scroll-behavior="smooth"` to restore the old behavior. [Upgrade to 16](https://nextjs.org/docs/app/guides/upgrading/version-16)
- UX/UI: With Cache Components, Suspense fallbacks ship in the static shell, so make them meaningful and layout-stable; see [UX, UI and accessibility](../cross-cutting/ux-ui-accessibility.md). [Caching](https://nextjs.org/docs/app/getting-started/caching)
- Architecture: pick one data-fetching approach (HTTP API, Data Access Layer, or component-level) per project; mixing makes audits harder. [Data security](https://nextjs.org/docs/app/guides/data-security)

## Verify
- Run `next build` and read the route output and warnings; run it in CI together with `tsc --noEmit` and ESLint/Biome. [Upgrade to 16](https://nextjs.org/docs/app/guides/upgrading/version-16)
- Run `npx next typegen` after route changes, then type-check. [Upgrade to 16](https://nextjs.org/docs/app/guides/upgrading/version-16)
- With Cache Components, use the dev overlay insights (blocking-route, blocking-prerender-random/-current-time/-crypto) as a check on Cache Components usage. [Caching](https://nextjs.org/docs/app/getting-started/caching)
- Search the bundle: grep `.next/static` for secrets and for server-only identifiers.
- Test each Server Action with an unauthenticated and a wrong-user request, and with malformed input. [Data security](https://nextjs.org/docs/app/guides/data-security)
- Lighthouse or field data for Core Web Vitals on production builds; see [HTML and CSS](html-css.md). [Upgrade to 16](https://nextjs.org/docs/app/guides/upgrading/version-16)
- Hydration: open pages with the console and check for mismatch warnings. [Hydration error](https://nextjs.org/docs/messages/react-hydration-error)
