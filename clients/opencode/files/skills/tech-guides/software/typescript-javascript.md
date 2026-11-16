# TypeScript and JavaScript

Applies to: Node 24, TypeScript 5.x to 7 (flag semantics from the tsconfig reference; not individually re-checked against 7), ECMAScript as documented on MDN. Related: [Node.js](../full-stack/node.md), [React](../full-stack/react.md), [security](../cross-cutting/security.md), [concurrency](../cross-cutting/concurrency.md), [reliability and observability](../cross-cutting/reliability-observability.md), [testing](../cross-cutting/testing.md)

## Correctness
- Enable `strict`; it turns on the family of strict checks, and without it whole classes of null and implicit-`any` bugs compile silently. [TSConfig strict](https://www.typescriptlang.org/tsconfig/)
- Enable `noUncheckedIndexedAccess`; indexing an array or record then yields `T | undefined`, otherwise out-of-range reads are typed as present and crash later. [TSConfig](https://www.typescriptlang.org/tsconfig/)
- Enable `exactOptionalPropertyTypes`; an optional property then means "absent", not "may be `undefined`", so `{ a: undefined }` is rejected for `a?: number`. [TSConfig](https://www.typescriptlang.org/tsconfig/)
- Keep `useUnknownInCatchVariables` on (part of `strict`); a caught value is `unknown` and must be narrowed before `.message` is read. [TSConfig](https://www.typescriptlang.org/tsconfig/)
- Enable `noImplicitAny`; when TypeScript cannot infer a type it falls back to `any` silently and disables checking for that value. [Everyday types](https://www.typescriptlang.org/docs/handbook/2/everyday-types.html)
- `any` turns off all further checks on a value and spreads through assignments; use `unknown` and narrow instead. [Everyday types](https://www.typescriptlang.org/docs/handbook/2/everyday-types.html)
- A type assertion (`as T`, postfix `!`) is erased at compile time and checks nothing at runtime; a wrong one throws no error and fails later. [Everyday types](https://www.typescriptlang.org/docs/handbook/2/everyday-types.html)
- Types do not exist at runtime: data from JSON, network, storage, env or user input has only the type you claim until a runtime check (schema validator or hand-written guard) proves it. [Everyday types](https://www.typescriptlang.org/docs/handbook/2/everyday-types.html)
- Enable `noImplicitOverride` so a renamed base method is not silently left un-overridden in subclasses. [TSConfig](https://www.typescriptlang.org/tsconfig/)
- Use `===` and `!==`; `==` converts types first (`"1" == 1`, `0 == false` are true) and gives surprising results. [MDN equality](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/Equality)
- `null == undefined` is true and neither equals `0`; if only one of them is meant, test it explicitly. [MDN equality](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/Equality)
- `NaN` is never equal to anything, itself included, so `x === NaN` is always false; use `Number.isNaN`. [MDN equality](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/Equality)
- Numbers are IEEE 754 doubles; integers are exact only up to `Number.MAX_SAFE_INTEGER` (2^53 - 1), beyond it `MAX_SAFE_INTEGER + 1 === MAX_SAFE_INTEGER + 2`. [MDN MAX_SAFE_INTEGER](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Number/MAX_SAFE_INTEGER)
- Use `BigInt` for integers that can exceed 2^53 - 1 (database ids, counters, money in minor units beyond that range); parsing them into `Number` rounds them silently. [MDN MAX_SAFE_INTEGER](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Number/MAX_SAFE_INTEGER)
- Binary floating point cannot hold most decimals exactly; arithmetic beyond about 15 to 17 significant digits rounds. Compare with a tolerance (`Number.EPSILON` scaled to the magnitude), never `===`. [MDN Number](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Number)
- `Number("")` and `Number(null)` are `0`, `Number("100a")` is `NaN`; validate string input before converting. [MDN Number](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Number)
- `Date` months are 0-based (`0` is January, `11` December) and out-of-range values roll over (month 12 becomes January of the next year). [MDN Date](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Date)
- Without an offset, a date-only ISO string (`"2011-10-10"`) is parsed as UTC but a date-time string (`"2011-10-10T14:48:00"`) as local time; always write an explicit offset or `Z`. [MDN Date](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Date)
- Only the ISO date-time format is guaranteed to parse everywhere; any other string is implementation-dependent, including its time zone. [MDN Date](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Date)
- A `Date` outside +/- 8.64e15 ms or built from garbage holds `NaN` ("Invalid Date") and does not throw; check `Number.isNaN(date.getTime())` after parsing. [MDN Date](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Date)
- `Array.prototype.forEach` expects a synchronous callback and does not wait for promises; an `async` callback returns promises that are discarded, so code after the loop runs first and errors are lost. [MDN forEach](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/forEach)
- `forEach` skips empty slots in sparse arrays and cannot be stopped except by throwing; use `for...of`, `some` or `find` for early exit. [MDN forEach](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/forEach)
- `this` is set by how a function is called, not where it is defined; a method passed as a callback or extracted into a variable loses its object. [MDN this](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/this)
- In strict code (all classes and ES modules) a detached method's `this` is `undefined` and `this.x` throws `TypeError`. [MDN this](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/this)
- Arrow functions take `this` from the enclosing scope and ignore `call`, `apply` and `bind`; `bind` only works once, the first binding wins. [MDN this](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/this)
- Return (or `await`) every promise you start in a `then` callback; an un-returned promise is "floating", its failure is untracked and the next step races it. [MDN using promises](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Using_promises)
- `Promise.all` rejects at the first failure but the other operations keep running and their results are unavailable; use `Promise.allSettled` when all outcomes matter. [MDN using promises](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Using_promises)
- A `try`/`catch` catches a rejection only if the promise is `await`ed inside it; a missing `await` lets the rejection escape as an unhandled rejection. [MDN using promises](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Using_promises)
- Put `"type"` in `package.json` (`"module"` or `"commonjs"`); it decides how `.js` files load, and `.mjs`/`.cjs` always override it. [Node packages](https://nodejs.org/docs/latest-v24.x/api/packages.html)
- ES modules need full relative specifiers with the file extension (`./a.js`), have no `__dirname`/`__filename` (use `import.meta.dirname`/`import.meta.filename`) and no `require` (use `module.createRequire`). [Node ESM](https://nodejs.org/docs/latest-v24.x/api/esm.html)
- Importing JSON in ESM needs `with { type: 'json' }`; without it the import fails. [Node ESM](https://nodejs.org/docs/latest-v24.x/api/esm.html)
- CommonJS named exports seen from ESM are detected statically; names added to `module.exports` at runtime are not found, use the default import. [Node ESM](https://nodejs.org/docs/latest-v24.x/api/esm.html)
- `require()` of an ES module works only if that module has no top-level `await`. [Node ESM](https://nodejs.org/docs/latest-v24.x/api/esm.html)
- Enable `verbatimModuleSyntax` (or at least `isolatedModules`) when files are transpiled one at a time, so type-only imports and constructs a single-file transpiler cannot handle are flagged. [TSConfig](https://www.typescriptlang.org/tsconfig/)
- `erasableSyntaxOnly` errors on TypeScript-only constructs with runtime behavior (enums, namespaces with code, parameter properties); enable it when the runtime strips types without compiling them. [TSConfig](https://www.typescriptlang.org/tsconfig/)

## Performance
- Avoid regexes with nested quantifiers `(a+)*`, overlapping alternation `(a|a)*` or backreferences `(a.*) \1`; crafted input makes matching take exponential time and freezes the thread. [Node: don't block the event loop](https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop)
- Use `indexOf`/`includes` for plain substring tests; they are O(n) and never backtrack. [Node: don't block the event loop](https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop)
- Regex literals are compiled when the script loads, so keep constant patterns as literals outside hot loops. [MDN regular expressions](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Regular_expressions)
- `JSON.parse` and `JSON.stringify` are O(n) and block the thread for the whole payload; stream, chunk or bound client-supplied sizes. [Node: don't block the event loop](https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop)
- Run independent async work concurrently (`Promise.all`) instead of `await` in a loop; sequential awaits add every latency together. [MDN using promises](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Using_promises)
- Shared guidance on measuring and algorithmic cost: [performance](../cross-cutting/performance.md).

## Security
- Prototype pollution: a write like `obj[key1][key2] = value` with attacker-controlled keys can reach `Object.prototype` (via `__proto__`, or `constructor` and `prototype`); reject those keys and never deep-merge untrusted objects naively. [MDN prototype pollution](https://developer.mozilla.org/en-US/docs/Web/Security/Attacks/Prototype_pollution)
- Use `Map`/`Set` or objects created with `{ __proto__: null }` for key-value data keyed by user input; they have no inherited properties to pollute or read. [MDN prototype pollution](https://developer.mozilla.org/en-US/docs/Web/Security/Attacks/Prototype_pollution)
- Read security-relevant flags with `Object.hasOwn(obj, "isAdmin")`; an inherited polluted `isAdmin` otherwise passes the check. [MDN prototype pollution](https://developer.mozilla.org/en-US/docs/Web/Security/Attacks/Prototype_pollution)
- Iterate with `Object.keys` and `for...of`, not `for...in`; `for...in` also visits inherited (possibly polluted) keys. [MDN prototype pollution](https://developer.mozilla.org/en-US/docs/Web/Security/Attacks/Prototype_pollution)
- `JSON.parse` creates `__proto__` as an ordinary property, but `Object.assign` and `for...in` merges can then trigger the `__proto__` setter; validate parsed input against a schema and reject unexpected keys. [MDN prototype pollution](https://developer.mozilla.org/en-US/docs/Web/Security/Attacks/Prototype_pollution)
- Bound input length before matching a regex, and treat a vulnerable pattern on untrusted input as a denial-of-service hole. [Node: don't block the event loop](https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop)
- Injection, secrets, authn/authz and dependency rules are in [security](../cross-cutting/security.md).

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| `TypeError: Cannot read properties of undefined (reading 'x')` | High | Unchecked index or optional value; assertion or `any` hid it | `noUncheckedIndexedAccess`, narrow before use, validate at the boundary |
| ID or amount off by a few units after JSON round trip | High | Integer above `MAX_SAFE_INTEGER` parsed as `Number` | Transport as string, parse to `BigInt` |
| `0.1 + 0.2 !== 0.3` check fails | Medium | Binary floating point | Tolerance comparison or integer minor units |
| Date one month off, or one day off in some time zones | High | 0-based month; date-only string parsed as UTC then shown in local time | Pass explicit month index; always use explicit offset or `Z`; format with a fixed time zone |
| `Invalid Date` / `NaN` in output | Medium | Non-ISO string parsed implementation-dependently | Parse ISO strings only, check `getTime()` |
| Data not yet loaded after `array.forEach(async ...)` | High | `forEach` ignores returned promises | `for...of` with `await`, or `Promise.all(array.map(...))` |
| `[UnhandledPromiseRejection: ...]` and process exit code 1 | High | Rejection without handler (floating promise, missing `await`/`catch`) | Await or return every promise, add a final `.catch`, see [Node.js](../full-stack/node.md) |
| `TypeError: Cannot read properties of undefined` inside a class method used as callback | High | Detached method lost `this` | Arrow function wrapper, `bind` once, or an arrow class field |
| `ERR_MODULE_NOT_FOUND` / "Cannot find module './x'" in ESM | High | Relative import without extension | Write the extension (`./x.js`) |
| `ReferenceError: __dirname is not defined in ES module scope` | Medium | CommonJS global used in ESM | `import.meta.dirname` / `import.meta.filename` |
| `ReferenceError: require is not defined in ES module scope` | Medium | `require` used in ESM | `import`, or `createRequire(import.meta.url)` |
| Request hangs, CPU at 100 percent on one input | High | Catastrophic regex backtracking | Rewrite pattern without nested quantifiers, bound length, use a linear-time engine |
| Every object suddenly has an unexpected property | Critical | Prototype pollution | Reject `__proto__`/`constructor`/`prototype` keys, null-prototype objects, schema validation |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| `x as User` on parsed JSON | Validate with a schema or type guard, then narrow | Assertions are erased; runtime shape is unchecked |
| `any` for "unknown shape" | `unknown` plus narrowing | `any` disables all checks downstream |
| `value!` to silence null errors | Handle the `null`/`undefined` branch | `!` has no runtime effect, the crash just moves |
| `==` with mixed types | `===` | Coercion rules produce surprises |
| `arr.forEach(async x => ...)` | `for...of` + `await`, or `Promise.all(arr.map(...))` | `forEach` discards the promises |
| Fire-and-forget `doWork()` | `await doWork()` or attach `.catch` | Unhandled rejection ends the process in Node |
| `new Date("12/31/2024")` | ISO string with offset, or a date library | Non-ISO parsing varies by runtime |
| `for (k in userObject)` | `Object.keys(userObject)` | Inherited keys leak in |
| `{}` as dictionary for user keys | `Map` or `{ __proto__: null }` | `__proto__`/`constructor` collide |
| `parseInt(str)` without validation | Validate, then `Number(str)` and `Number.isNaN` | Partial parses and `NaN` slip through |
| `obj.method` passed as callback | Arrow wrapper or `bind` | `this` is lost |
| `@ts-ignore` / `@ts-expect-error` to pass the build | Fix the type or the data | Hides a real defect (and violates the project rule) |

## Edge cases
- Functional: `document.all == null` is true but `document.all === null` is false, a documented exception to the equality rules. [MDN equality](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/Equality)
- Functional: a `Date` month past the valid range rolls over silently instead of failing (month 12 becomes January of the next year); validate user-supplied parts first. [MDN Date](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Date)
- Functional: binding a class method in the constructor (`this.m = this.m.bind(this)`) copies the function per instance; accept that cost only where the method is detached. [MDN this](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/this)
- Non-functional (reliability): adding a `process.on("unhandledRejection")` listener that does nothing silently drops every rejection. [MDN using promises](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Using_promises)
- Non-functional (reliability): `Promise.all` leaves the other operations running after one rejects, so cancel them (for example with an `AbortSignal`) where cleanup matters; see [concurrency](../cross-cutting/concurrency.md). [MDN using promises](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Using_promises)
- Non-functional (security): `Object.freeze(Object.prototype)` makes assignments fail silently in sloppy mode and throw in strict mode, and polyfills must load before it. [MDN prototype pollution](https://developer.mozilla.org/en-US/docs/Web/Security/Attacks/Prototype_pollution)
- Non-functional (security): spread (`{ ...obj }`) does not trigger the `__proto__` setter, but `Object.assign` does. [MDN prototype pollution](https://developer.mozilla.org/en-US/docs/Web/Security/Attacks/Prototype_pollution)
- Architecture: a package that exposes both `import` and `require` entry points can be loaded twice, producing two module instances with separate state; Node's docs flag this as a hazard of the dual `"import"`/`"require"` conditions. [Node packages](https://nodejs.org/docs/latest-v24.x/api/packages.html)
- Architecture: once `"exports"` is defined in a package, unlisted subpaths fail with `ERR_PACKAGE_PATH_NOT_EXPORTED`; list every previously supported entry point when adding it. [Node packages](https://nodejs.org/docs/latest-v24.x/api/packages.html)

## Verify
- Compiler: `tsc --noEmit` with `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride` and `verbatimModuleSyntax` on. [TSConfig](https://www.typescriptlang.org/tsconfig/)
- Linter: typescript-eslint rules `no-floating-promises`, `no-misused-promises`, `no-explicit-any`, `no-non-null-assertion`, plus core ESLint `eqeqeq`; run the project's configured linter.
- Runtime checks: run with `node --unhandled-rejections=strict` in tests so a stray rejection fails the run. [Node process](https://nodejs.org/docs/latest-v24.x/api/process.html)
- Tests: add cases for `0`, empty string, `NaN`, values above `MAX_SAFE_INTEGER`, month 11/0, and a date-only versus date-time string, with the time zone pinned (see [testing](../cross-cutting/testing.md)).
- Regex: run candidate patterns against a long near-miss input (for example 50 repeated characters plus one wrong character) and time it.
