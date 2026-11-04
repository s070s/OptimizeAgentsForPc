# C and C++

Applies to: C17/C23 and C++20/23 (cppreference); GCC and Clang current documentation; MSVC (Visual Studio 2022, `msvc-170`). Related: [security](../cross-cutting/security.md), [concurrency](../cross-cutting/concurrency.md), [performance](../cross-cutting/performance.md), [testing](../cross-cutting/testing.md), [Rust](rust.md)

## Correctness
- Never rely on code that has undefined behavior (UB) "working": with optimization the compiler may assume UB never happens and delete checks. [cppreference UB](https://en.cppreference.com/w/cpp/language/ub)
- Signed integer overflow is UB (it may wrap, trap or be optimized away); `x + 1 > x` can compile to `true`. Check the range before the operation. [C arithmetic operators](https://en.cppreference.com/w/c/language/operator_arithmetic)
- Unsigned arithmetic is defined: modulo 2^n. Wraparound of unsigned values is therefore a logic bug, not UB. [C arithmetic operators](https://en.cppreference.com/w/c/language/operator_arithmetic)
- Integer division or remainder by zero is UB; `INT_MIN / -1` and `INT_MIN % -1` overflow. Guard the divisor and that pair. [C arithmetic operators](https://en.cppreference.com/w/c/language/operator_arithmetic)
- A shift by a negative count or a count at least the width of the promoted left operand is UB; `1 << 32` on a 32-bit `int` is invalid. [C arithmetic operators](https://en.cppreference.com/w/c/language/operator_arithmetic)
- Operands narrower than `int` are promoted to `int` (or `unsigned int`) before the operation; shifts and `~` on `char`/`short` act on the promoted value. [C arithmetic operators](https://en.cppreference.com/w/c/language/operator_arithmetic)
- Comparing signed with unsigned of the same rank converts the signed value to unsigned: `-1 < 1u` is false. Compare after range checks, or use one signedness. [C arithmetic operators](https://en.cppreference.com/w/c/language/operator_arithmetic)
- Reading an automatic scalar with no initializer reads an indeterminate value, which is UB before C++26 (erroneous behavior in C++26); initialize with `{}` or a value. [cppreference initialization](https://en.cppreference.com/w/cpp/language/initialization)
- Access out of array bounds, through a null pointer, or through a pointer after `realloc`/`free` is UB; the check must happen before the access. [cppreference UB](https://en.cppreference.com/w/cpp/language/ub)
- Reading or writing an object through a glvalue of an unrelated type breaks the aliasing rules (UB); only `char`, `unsigned char`, `std::byte` and the object's own (or its signed/unsigned) type may alias. [reinterpret_cast](https://en.cppreference.com/w/cpp/language/reinterpret_cast)
- Reinterpret object bytes with `std::memcpy` or `std::bit_cast` (C++20), not `*reinterpret_cast<T*>(&x)`. [reinterpret_cast](https://en.cppreference.com/w/cpp/language/reinterpret_cast)
- `std::unreachable()` (C++23) is UB if reached; use it only where the branch is provably impossible. [std::unreachable](https://en.cppreference.com/w/cpp/utility/unreachable)
- A data race (unsynchronized conflicting accesses, one a write) is UB; see [concurrency](../cross-cutting/concurrency.md) for locking design. [cppreference UB](https://en.cppreference.com/w/cpp/language/ub)
- `gets` was removed in C11 because it cannot bound its input; use `fgets` with the buffer size. [gets](https://en.cppreference.com/w/c/io/gets)
- `strcpy` has UB when the destination is too small, the source is not terminated, or the buffers overlap; the destination needs `strlen(src) + 1` bytes. [strcpy](https://en.cppreference.com/w/c/string/byte/strcpy)
- Annex K functions (`strcpy_s`, `gets_s`) exist only if the implementation defines `__STDC_LIB_EXT1__`; do not assume them. [strcpy](https://en.cppreference.com/w/c/string/byte/strcpy)
- A class that needs a user-defined destructor, copy constructor or copy assignment almost certainly needs all three (rule of three). [rule of three/five/zero](https://en.cppreference.com/w/cpp/language/rule_of_three)
- Declaring a destructor, copy constructor or copy assignment (even `= default`) suppresses the implicit move operations; declare all five or none (rule of five). [rule of three/five/zero](https://en.cppreference.com/w/cpp/language/rule_of_three)
- Classes that do not manage a resource declare none of the five special members and hold members that own their resources (rule of zero); a polymorphic base declares `virtual ~Base() = default;` and defaults the other four. [rule of three/five/zero](https://en.cppreference.com/w/cpp/language/rule_of_three)
- Own heap memory with `std::unique_ptr` (not copyable, moved); build it with `std::make_unique`. [unique_ptr](https://en.cppreference.com/w/cpp/memory/unique_ptr)
- Deleting a derived object through a base pointer needs a `virtual` base destructor, otherwise UB. [unique_ptr](https://en.cppreference.com/w/cpp/memory/unique_ptr)
- Never create two `shared_ptr` owners from the same raw pointer (two control blocks, double delete); copy the existing `shared_ptr`. [shared_ptr](https://en.cppreference.com/w/cpp/memory/shared_ptr)
- `shared_ptr` cycles are never freed; break the back-reference with `weak_ptr`. [shared_ptr](https://en.cppreference.com/w/cpp/memory/shared_ptr)
- `std::move` only casts to an rvalue; a moved-from object is valid but unspecified, so call only functions without preconditions on it. [std::move](https://en.cppreference.com/w/cpp/utility/move)
- `std::move` on a `const` object selects the copy constructor; the "move" silently copies. [std::move](https://en.cppreference.com/w/cpp/utility/move)
- `push_back`/`emplace_back` invalidate all iterators when capacity changes, otherwise only `end()`; `insert` invalidates all on reallocation, otherwise from the insertion point on; `erase` from the erase point on; `clear` invalidates all. [vector](https://en.cppreference.com/w/cpp/container/vector)
- An exception leaving a `noexcept` function calls `std::terminate`, and stack unwinding is not guaranteed first. [noexcept specifier](https://en.cppreference.com/w/cpp/language/noexcept_spec)
- Destructors are implicitly `noexcept`; a destructor that throws ends the program unless declared `noexcept(false)`. [noexcept specifier](https://en.cppreference.com/w/cpp/language/noexcept_spec)
- Name RAII lock objects: `std::lock_guard<std::mutex>{m};` creates a temporary that unlocks at the end of the statement, and `std::lock_guard(m);` declares a new variable `m`. [lock_guard](https://en.cppreference.com/w/cpp/thread/lock_guard)
- Lock several mutexes with one `std::scoped_lock` (C++17); locking them one by one in different orders can deadlock. [lock_guard](https://en.cppreference.com/w/cpp/thread/lock_guard)

## Performance
- Build the version you measure with optimization on; debug information does not change optimization (`-g` with `-O`, MSVC `/Zi`). [GCC debugging options](https://gcc.gnu.org/onlinedocs/gcc/Debugging-Options.html)
- Profile a release build with debug info: GCC/Clang `-O2 -g`; MSVC `/O2 /Zi` plus linker `/DEBUG` so symbols resolve. [GCC debugging options](https://gcc.gnu.org/onlinedocs/gcc/Debugging-Options.html)
- MSVC `/Zi` puts symbols in a PDB and does not affect optimizations; `/ZI` (Edit and Continue) disables most optimizations. [/Z7, /Zi, /ZI](https://learn.microsoft.com/en-us/cpp/build/reference/z7-zi-zi-debug-information-format)
- Sanitizer builds are for testing, not for benchmarking: ASan slows about 2x, TSan about 5-15x. [ASan](https://clang.llvm.org/docs/AddressSanitizer.html), [TSan](https://clang.llvm.org/docs/ThreadSanitizer.html)
- `std::make_shared` does one allocation for object and control block; constructing from a raw pointer needs two. [shared_ptr](https://en.cppreference.com/w/cpp/memory/shared_ptr)
- Use `reserve` before filling a vector of known size: it avoids reallocation and the iterator invalidation that comes with it. [vector](https://en.cppreference.com/w/cpp/container/vector)
- Measurement method and algorithmic cost: see [performance](../cross-cutting/performance.md).

## Security
- Memory-safety bugs (buffer overflow, use after free, double free) are the main exploit class; bound every copy and test with ASan. [ASan](https://clang.llvm.org/docs/AddressSanitizer.html)
- Use bounded input (`fgets`, `std::string`, `std::span`) and check every length computation for overflow before allocating. [gets](https://en.cppreference.com/w/c/io/gets)
- `calloc` overflow, allocation-size-too-big and alloc/dealloc mismatches are reported by MSVC ASan; run it in CI. [MSVC ASan](https://learn.microsoft.com/en-us/cpp/sanitizers/asan)
- Do not ship ASan builds to production; MSVC states it is not for production use. [MSVC ASan](https://learn.microsoft.com/en-us/cpp/sanitizers/asan)
- `-Wformat=2` adds `-Wformat-nonliteral` and `-Wformat-security`; never pass untrusted text as a format string. [GCC warning options](https://gcc.gnu.org/onlinedocs/gcc/Warning-Options.html)
- Input validation, secrets and injection: see [security](../cross-cutting/security.md).

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| `heap-use-after-free`, `stack-use-after-return`, `double-free` from ASan | Critical | Pointer used after the object died or freed twice | Single owner via `unique_ptr`; fix the lifetime ([ASan](https://clang.llvm.org/docs/AddressSanitizer.html)) |
| `heap-buffer-overflow` / `stack-buffer-overflow` | Critical | Write past the allocation | Bound the copy; use `std::string`/`std::vector`/`std::span` ([MSVC ASan](https://learn.microsoft.com/en-us/cpp/sanitizers/asan)) |
| `runtime error: signed integer overflow` (UBSan) | High | Signed result not representable | Check range first or use a wider/unsigned type deliberately ([UBSan](https://clang.llvm.org/docs/UndefinedBehaviorSanitizer.html)) |
| UBSan `shift` report (count negative or at least the promoted width) | High | Invalid shift count | Check the count before shifting ([UBSan](https://clang.llvm.org/docs/UndefinedBehaviorSanitizer.html)) |
| UBSan `null` or `alignment` report | High | Null or misaligned pointer use | Check for null; use `memcpy` for unaligned data ([UBSan](https://clang.llvm.org/docs/UndefinedBehaviorSanitizer.html)) |
| `WARNING: ThreadSanitizer: data race` | High | Unsynchronized conflicting accesses | Add a mutex or atomic ([TSan](https://clang.llvm.org/docs/ThreadSanitizer.html)) |
| Check or branch disappears at `-O2`, works at `-O0` | High | UB made the compiler assume the path impossible | Remove the UB; do not turn optimization off ([cppreference UB](https://en.cppreference.com/w/cpp/language/ub)) |
| Crash or garbage after `v.push_back(...)` inside a loop over `v` | High | Iterator or reference invalidated by reallocation | Index, `reserve`, or collect changes and apply after ([vector](https://en.cppreference.com/w/cpp/container/vector)) |
| `terminate called after throwing an instance of ...` | High | Exception escaped `noexcept` function or destructor | Catch inside, or remove `noexcept` ([noexcept](https://en.cppreference.com/w/cpp/language/noexcept_spec)) |
| `-1 < 1u` is false; loop over `size_t` never ends or runs ~4 billion times | High | Signed converted to unsigned | Compare same signedness; count down with `i-- > 0` ([arithmetic](https://en.cppreference.com/w/c/language/operator_arithmetic)) |
| `LNK1356: cannot find library 'clang_rt.asan_dynamic-i386.lib'` | Medium | ASan component missing in Visual Studio | Install the C++ AddressSanitizer component ([MSVC ASan](https://learn.microsoft.com/en-us/cpp/sanitizers/asan)) |
| Behavior differs after `std::move(const_obj)` | Medium | Copy chosen, not move | Do not move from `const`; drop the `const` ([std::move](https://en.cppreference.com/w/cpp/utility/move)) |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| `gets`, unbounded `strcpy` | `fgets`, `std::string`, bounded copy with explicit size | Buffer overflow ([gets](https://en.cppreference.com/w/c/io/gets)) |
| `*(T*)&x` / `*reinterpret_cast<T*>(&x)` | `std::memcpy` or `std::bit_cast` | Aliasing UB ([reinterpret_cast](https://en.cppreference.com/w/cpp/language/reinterpret_cast)) |
| Raw `new`/`delete` | `std::make_unique`, `std::vector`, `std::string` | Leaks and double free ([unique_ptr](https://en.cppreference.com/w/cpp/memory/unique_ptr)) |
| Two `shared_ptr` from one raw pointer | Copy the existing `shared_ptr` | Double delete ([shared_ptr](https://en.cppreference.com/w/cpp/memory/shared_ptr)) |
| Custom destructor only | Rule of five, or rule of zero with owning members | Shallow copies, lost move ([rule of three](https://en.cppreference.com/w/cpp/language/rule_of_three)) |
| `int x;` then use | `int x{};` or initialize at declaration | Indeterminate read ([initialization](https://en.cppreference.com/w/cpp/language/initialization)) |
| `std::lock_guard<std::mutex>{m};` | `std::lock_guard<std::mutex> lock(m);` | Temporary unlocks immediately ([lock_guard](https://en.cppreference.com/w/cpp/thread/lock_guard)) |
| Locking two mutexes one after the other | `std::scoped_lock lock(m1, m2);` | Deadlock ([lock_guard](https://en.cppreference.com/w/cpp/thread/lock_guard)) |
| Silencing a warning with `/wd` or a cast | Fix the cause | Hides real defects ([MSVC warning level](https://learn.microsoft.com/en-us/cpp/build/reference/compiler-option-warning-level)) |

## Edge cases
- Functional: `a % b` follows `(a/b)*b + a%b == a`; integer division truncates toward zero. [C arithmetic operators](https://en.cppreference.com/w/c/language/operator_arithmetic)
- Functional: `>>` on a negative signed value is implementation-defined in C; in C++20 and later it is an arithmetic shift (rounds toward negative infinity). [C arithmetic operators](https://en.cppreference.com/w/c/language/operator_arithmetic)
- Functional: floating-point division by zero is defined by IEEE 754 (infinity or NaN), unlike the integer case. [C arithmetic operators](https://en.cppreference.com/w/c/language/operator_arithmetic)
- Functional: an indeterminate `unsigned char` or `std::byte` may only be copied into another object of those types; any other use is UB. [cppreference initialization](https://en.cppreference.com/w/cpp/language/initialization)
- Functional: `int c();` at block scope declares a function, not a variable; use `int c{};`. [cppreference initialization](https://en.cppreference.com/w/cpp/language/initialization)
- Functional: the array form `unique_ptr<T[]>` calls `delete[]` and provides `operator[]`; use it (or `std::vector`) for arrays. [unique_ptr](https://en.cppreference.com/w/cpp/memory/unique_ptr)
- Non-functional (concurrency): concurrent calls on different `shared_ptr` copies are safe; concurrent non-const access to the same `shared_ptr` object, or a write to the pointee concurrent with any access, is a race. [shared_ptr](https://en.cppreference.com/w/cpp/memory/shared_ptr)
- Non-functional (reliability): `-Wuninitialized`/`-Wmaybe-uninitialized` depend on optimization, so they can differ by build type. [GCC warning options](https://gcc.gnu.org/onlinedocs/gcc/Warning-Options.html)
- Non-functional (tooling): ASan and TSan instrument the whole program; mixing instrumented and uninstrumented code misses races or gives false positives (TSan). [TSan](https://clang.llvm.org/docs/ThreadSanitizer.html)
- Non-functional (tooling): MSVC ASan is incompatible with `/RTC`, incremental linking and Edit and Continue (`/ZI`), and supports x86/x64 only. [MSVC ASan](https://learn.microsoft.com/en-us/cpp/sanitizers/asan)
- Non-functional (tooling): TSan needs position-independent executables; Clang adds `-fPIE`/`-pie` automatically. [TSan](https://clang.llvm.org/docs/ThreadSanitizer.html)
- Architecture: a type held by `unique_ptr` may be incomplete (pimpl) as long as it is complete where the deleter runs. [unique_ptr](https://en.cppreference.com/w/cpp/memory/unique_ptr)
- Architecture: Annex K availability varies by implementation, so portable code needs its own bounded helpers. [strcpy](https://en.cppreference.com/w/c/string/byte/strcpy)

## Verify
- Warnings as errors, GCC/Clang: `-Wall -Wextra -Werror`; `-Wall` and `-Wextra` are not "all warnings", add `-Wformat=2` and others deliberately. [GCC warning options](https://gcc.gnu.org/onlinedocs/gcc/Warning-Options.html)
- Warnings as errors, MSVC: `/W4 /WX` (Microsoft recommends `/W4` for lint-like warnings, `/Wall` adds off-by-default ones). [MSVC warning level](https://learn.microsoft.com/en-us/cpp/build/reference/compiler-option-warning-level)
- AddressSanitizer: compile and link with `-fsanitize=address -O1 -g -fno-omit-frame-pointer`; catches heap/stack/global overflow, use after free/return/scope, double free. [ASan](https://clang.llvm.org/docs/AddressSanitizer.html)
- MSVC AddressSanitizer: `cl /fsanitize=address /Zi`. [MSVC ASan](https://learn.microsoft.com/en-us/cpp/sanitizers/asan)
- UndefinedBehaviorSanitizer: `-fsanitize=undefined`; add `-fno-sanitize-recover=...` to stop at the first report; `unsigned-integer-overflow` is not in the group. [UBSan](https://clang.llvm.org/docs/UndefinedBehaviorSanitizer.html)
- ThreadSanitizer: `-fsanitize=thread -O1 -g`, in its own build. [TSan](https://clang.llvm.org/docs/ThreadSanitizer.html)
- Static analysis, Clang: `clang-tidy` with `-checks=` (families `bugprone-`, `cppcoreguidelines-`, `clang-analyzer-`, `performance-`) and `--warnings-as-errors`. [clang-tidy](https://clang.llvm.org/extra/clang-tidy/)
- Static analysis, MSVC: `/analyze` (use `/analyze:ruleset` to choose rules, `/analyze:external-` to skip external headers). [/analyze](https://learn.microsoft.com/en-us/cpp/build/reference/analyze-code-analysis)
- Run the sanitizer builds over the unit tests; see [testing](../cross-cutting/testing.md).
