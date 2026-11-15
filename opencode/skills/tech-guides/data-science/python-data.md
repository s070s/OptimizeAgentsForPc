# Python data stack (NumPy, pandas)

Applies to: NumPy 2.x and pandas 3.0 / 3.1 (rules marked 2.x name the older behaviour; pandas 3.0 requires Python 3.11+ and NumPy 1.26+). Related: [Python](../software/python.md), [ML evaluation](ml-evaluation.md), [performance](../cross-cutting/performance.md), [reliability and observability](../cross-cutting/reliability-observability.md), [testing](../cross-cutting/testing.md)

## Correctness
- Never use chained assignment (`df["a"][mask] = 0`, `df[mask]["a"] = 0`): under Copy-on-Write (default and only mode in pandas 3.0) it never updates `df`. Use `df.loc[mask, "a"] = 0`. [Copy-on-Write](https://pandas.pydata.org/docs/user_guide/copy_on_write.html)
- Every pandas result behaves as a copy: modifying a derived object never changes its parent; `SettingWithCopyWarning` is gone and defensive `.copy()` is not needed. [what's new 3.0](https://pandas.pydata.org/docs/whatsnew/v3.0.0.html#consistent-copy-view-behaviour-with-copy-on-write)
- Do not call `inplace=True` methods on a selected column (`df["a"].fillna(0, inplace=True)`): assign back, `df["a"] = df["a"].fillna(0)`. [Copy-on-Write](https://pandas.pydata.org/docs/user_guide/copy_on_write.html)
- Writing to arrays obtained from pandas may fail because they can be read-only; use `to_numpy(copy=True)` when you need to mutate. [Copy-on-Write](https://pandas.pydata.org/docs/user_guide/copy_on_write.html)
- Missing values: `NaN` for NumPy floats/objects, `NaT` for datetimes, `pd.NA` for nullable dtypes. Test with `isna()`, never `== np.nan` or `== pd.NA`. [missing data](https://pandas.pydata.org/docs/user_guide/missing_data.html#values-considered-missing)
- `pd.NA` has no truth value: `if`, `and`, `or` raise `TypeError`; combine with `&`, `|`, `~` and handle NA with `isna()`. [NA in boolean context](https://pandas.pydata.org/docs/user_guide/missing_data.html#na-in-a-boolean-context)
- Integer columns that gain a missing value become `float64`; use nullable `Int64` (or `convert_dtypes()`) to keep integers. [gotchas](https://pandas.pydata.org/docs/user_guide/gotchas.html#support-for-integer-na)
- Boolean masks of nullable `boolean` dtype treat `NA` as `False` in `.loc` and `[]`; rows with NA are dropped silently. [indexing](https://pandas.pydata.org/docs/user_guide/indexing.html)
- pandas 3.0 infers strings as the `str` dtype (missing is `NaN`); it holds only strings, so assigning a non-string fails, and `dtype == object` checks break. [what's new 3.0](https://pandas.pydata.org/docs/whatsnew/v3.0.0.html#dedicated-string-data-type-by-default)
- pandas 3.0 infers datetime resolution (strings give microseconds): `astype("int64")` of datetimes is 1000x smaller than with nanoseconds; use `as_unit()`. [what's new 3.0](https://pandas.pydata.org/docs/whatsnew/v3.0.0.html#datetime-timedelta-resolution-inference)
- Combine conditions with `&`, `|`, `~` and parenthesise each comparison; `and`/`or`/`if series:` raise "truth value is ambiguous". [gotchas](https://pandas.pydata.org/docs/user_guide/gotchas.html#using-if-truth-statements-with-pandas)
- `x in series` tests the index, not the values; use `series.isin([x])`. [gotchas](https://pandas.pydata.org/docs/user_guide/gotchas.html#using-the-in-operator)
- `.loc[a:b]` slices include both ends; `.iloc` is positional and excludes the end. `.loc` assignment aligns on labels, so swapping columns needs `.to_numpy()` or `.iloc`. [indexing](https://pandas.pydata.org/docs/user_guide/indexing.html)
- `merge` with duplicate keys multiplies rows (n x m); pass `validate="one_to_one"`, `"one_to_many"` or `"many_to_one"` to fail on unexpected duplicates. [merge uniqueness](https://pandas.pydata.org/docs/user_guide/merging.html#merge-key-uniqueness)
- Use `indicator=True` when merging to count `left_only`/`right_only` rows and prove the join kept what you expect. [merge indicator](https://pandas.pydata.org/docs/user_guide/merging.html#merge-result-indicator)
- Overlapping non-key columns get `_x`/`_y` suffixes; set `suffixes=` explicitly. [merge suffixes](https://pandas.pydata.org/docs/user_guide/merging.html#overlapping-value-columns)
- `groupby` drops rows whose key is NaN unless `dropna=False`. [groupby NA](https://pandas.pydata.org/docs/user_guide/groupby.html#na-group-handling)
- `groupby` on a categorical key: `observed=False` adds every category (even unused); set `observed` explicitly. In 3.0 unobserved groups yield `0`/`1`/`True`/`False` for sum/prod/all/any, not NaN. [groupby observed](https://pandas.pydata.org/docs/whatsnew/v3.0.0.html#improved-behavior-in-groupby-for-observed-false)
- `groupby(...).apply` guesses whether the result reduces, transforms or filters; use `agg`, `transform` or named aggregation when you know which. [flexible apply](https://pandas.pydata.org/docs/user_guide/groupby.html#flexible-apply)
- Group keys are sorted by default (`sort=False` keeps first-appearance order) and become the index unless `as_index=False`. [groupby sorting](https://pandas.pydata.org/docs/user_guide/groupby.html#groupby-sorting)
- Time zones: `tz_localize` attaches a zone to naive values, `tz_convert` changes the zone of aware values; `tz_localize` on aware data raises `TypeError`. [tz_localize](https://pandas.pydata.org/docs/reference/api/pandas.Series.dt.tz_localize.html)
- DST: ambiguous or nonexistent wall times raise `ValueError` by default; choose `ambiguous=` and `nonexistent=` deliberately. [tz_localize](https://pandas.pydata.org/docs/reference/api/pandas.Series.dt.tz_localize.html)
- `to_datetime` with mixed UTC offsets raises unless `utc=True`; pass an explicit `format=`, and `errors="coerce"` only when NaT is an acceptable result. [to_datetime](https://pandas.pydata.org/docs/reference/api/pandas.to_datetime.html)
- `Timedelta` adds absolute time; `DateOffset` adds calendar time across DST. In 3.0 `offsets.Day` is a calendar day. [time series](https://pandas.pydata.org/docs/user_guide/timeseries.html)
- Compare floats with `np.isclose`/`math.isclose`, never `==`; `np.isclose` is asymmetric (`math.isclose` is symmetric) and its default `atol=1e-8` is wrong for values far below 1. [isclose](https://numpy.org/doc/stable/reference/generated/numpy.isclose.html)
- `np.std` on a NumPy array with NaN returns NaN (`np.nanstd` skips it); on a pandas object it dispatches to pandas with `ddof=0`, while `Series.std()` uses `ddof=1`. [missing data calculations](https://pandas.pydata.org/docs/user_guide/missing_data.html#calculations-with-missing-data)
- NumPy 2 (NEP 50): Python scalars adopt the array/NumPy scalar dtype (`np.float32(3) + 3.0` is float32); convert deliberately to keep precision. [NumPy 2 migration](https://numpy.org/doc/stable/numpy_2_0_migration_guide.html#changes-to-numpy-data-type-promotion)
- Fixed-width integers wrap silently on overflow (`int32`, `int64`); check bounds with `np.iinfo` or compute in float or Python ints. [NumPy types](https://numpy.org/doc/stable/user/basics.types.html#overflow-errors)
- `astype` follows C casting: `300` to `int8` becomes `44`. [NumPy types](https://numpy.org/doc/stable/user/basics.types.html#array-types-and-conversions-between-types)
- Broadcasting aligns trailing dimensions: shapes `(n,)` and `(n, 1)` are compatible and silently give `(n, n)`. Print `.shape` before combining. [broadcasting](https://numpy.org/doc/stable/user/basics.broadcasting.html#general-broadcasting-rules)
- Basic slicing returns a view (writes affect the original); boolean or integer-array indexing returns a copy. Test with `.base`. [copies and views](https://numpy.org/doc/stable/user/basics.copies.html#indexing-operations)
- NumPy 2: use `np.asarray` instead of `np.array(copy=False)`; removed aliases (`np.float_`, `np.NaN`, `np.Inf`) must be replaced. [NumPy 2 migration](https://numpy.org/doc/stable/numpy_2_0_migration_guide.html#adapting-to-changes-in-the-copy-keyword)
- Randomness: create `rng = np.random.default_rng(seed)` and pass `rng` down; do not rely on the global `np.random.seed`. [Generator](https://numpy.org/doc/stable/reference/random/generator.html)
- Parallel workers need independent streams: `rng.spawn(n)` (or `SeedSequence`), not the same seed in each worker. [spawn](https://numpy.org/doc/stable/reference/random/generator.html#accessing-the-bitgenerator-and-spawning)

## Performance
- Vectorise with column operations; element-wise `apply` of a Python function is several times slower than the built-in operator, and `apply(axis=1)` builds a Series per row. [enhancing performance](https://pandas.pydata.org/docs/user_guide/enhancingperf.html)
- `iterrows()` returns a Series per row (dtypes are not preserved across rows); `itertuples()` keeps dtypes and is faster. Never modify what you iterate. [iterrows](https://pandas.pydata.org/docs/reference/api/pandas.DataFrame.iterrows.html)
- `eval()`/`query()` pay off only on large frames (docs: over 100,000 rows) with multi-operation expressions; for simple ones they are slower. [eval](https://pandas.pydata.org/docs/user_guide/enhancingperf.html#expression-evaluation-via-eval)
- Load only needed columns (`usecols` for CSV, `columns=` for Parquet) instead of loading all and filtering. [scaling](https://pandas.pydata.org/docs/user_guide/scale.html#load-less-data)
- Use `category` for low-cardinality text; downcast with `pd.to_numeric(downcast=...)`. A categorical helps only while categories are much fewer than rows. [scaling](https://pandas.pydata.org/docs/user_guide/scale.html#use-efficient-datatypes)
- Process files bigger than memory in pieces (`chunksize`, or one file per iteration) and combine partial results. [chunking](https://pandas.pydata.org/docs/user_guide/scale.html#use-chunking)
- `df.info()` underreports object columns; use `memory_usage="deep"`. [gotchas](https://pandas.pydata.org/docs/user_guide/gotchas.html#dataframe-memory-usage)
- A NumPy view keeps its whole base buffer alive; `.copy()` a small slice to release the large array. [copies and views](https://numpy.org/doc/stable/user/basics.copies.html)
- Broadcasting can create large intermediates (a `(5,10,3)` array from `(10,3)` and `(5,1,3)`); check shapes before broadcasting big inputs. [broadcasting](https://numpy.org/doc/stable/user/basics.broadcasting.html)

## Security
- Do not unpickle (including pandas pickle readers) untrusted files; use CSV, Parquet or JSON for exchange. [pickle](https://docs.python.org/3/library/pickle.html)
- `DataFrame.eval()` and `query()` evaluate expressions; never interpolate untrusted strings into them, reference locals with `@name`. [eval](https://pandas.pydata.org/docs/user_guide/enhancingperf.html#expression-evaluation-via-eval)
- Treat file and network input as untrusted; other input, injection and secret rules: [security](../cross-cutting/security.md).

## Errors and causes
| Error or symptom | Severity | Cause | Fix |
|---|---|---|---|
| Assignment has no effect, `ChainedAssignmentError` warning | High | Chained assignment under Copy-on-Write | Single `.loc[rows, col] = value` [CoW](https://pandas.pydata.org/docs/user_guide/copy_on_write.html) |
| `ValueError: The truth value of a Series is ambiguous` | Medium | `if series:`, `and`/`or` on Series | `.any()`, `.all()`, `&`, `\|` [gotchas](https://pandas.pydata.org/docs/user_guide/gotchas.html#using-if-truth-statements-with-pandas) |
| `TypeError` from `pd.NA` in `if`/`and`/`or`/`not` | Medium | `pd.NA` in `if`/`and`/`or` | `isna()`, `&`/`\|` [NA](https://pandas.pydata.org/docs/user_guide/missing_data.html#na-in-a-boolean-context) |
| `MergeError: Merge keys are not unique in right dataset; not a one-to-one merge` | High | Duplicate keys with `validate=` set (correct detection) | Deduplicate or choose the real cardinality [merge](https://pandas.pydata.org/docs/user_guide/merging.html#merge-key-uniqueness) |
| Row count grows after merge / MemoryError | High | Many-to-many join | `validate=`, deduplicate keys [merge types](https://pandas.pydata.org/docs/user_guide/merging.html#merge-types) |
| `ValueError: Mixed timezones detected. Pass utc=True in to_datetime` | Medium | Strings with different UTC offsets | `utc=True` then `tz_convert` [to_datetime](https://pandas.pydata.org/docs/reference/api/pandas.to_datetime.html) |
| `ValueError` from `tz_localize` on DST transition | Medium | Ambiguous or nonexistent local time | `ambiguous=`, `nonexistent=` [tz_localize](https://pandas.pydata.org/docs/reference/api/pandas.Series.dt.tz_localize.html) |
| `TypeError: Cannot setitem on a Categorical with a new category` | Medium | Value not in `categories` | `add_categories()` first [categorical](https://pandas.pydata.org/docs/user_guide/categorical.html) |
| Values turned to NaN after `set_categories` | High | Omitted or misspelled category | Check NaNs after the call; use `add_categories` [categorical](https://pandas.pydata.org/docs/user_guide/categorical.html) |
| `ValueError: operands could not be broadcast together` | Medium | Incompatible trailing dimensions | Reshape with `newaxis`/`reshape` [broadcasting](https://numpy.org/doc/stable/user/basics.broadcasting.html#general-broadcasting-rules) |
| Result shape `(n, n)` instead of `(n,)` | High | `(n,)` combined with `(n, 1)` | Make shapes match (`ravel()`) [broadcasting](https://numpy.org/doc/stable/user/basics.broadcasting.html) |
| Negative or tiny number where a large integer expected | High | Fixed-width integer overflow (e.g. `prod()`) | Float, object or wider dtype [gotchas](https://pandas.pydata.org/docs/user_guide/gotchas.html#integer-overflow) |
| `AttributeError: `np.float_` was removed in the NumPy 2.0 release. Use `np.float64` instead.` (same pattern for `np.NaN`, `np.Inf`) | Medium | Alias removed in NumPy 2.0 | `np.float64`, `np.nan`, `np.inf`; Ruff `NPY201` [migration](https://numpy.org/doc/stable/numpy_2_0_migration_guide.html#main-namespace) |
| `ValueError` when writing into an array taken from pandas | Medium | The array is read-only | `to_numpy(copy=True)` [CoW](https://pandas.pydata.org/docs/user_guide/copy_on_write.html) |
| `TypeError` assigning a number into a text column (3.0) | Medium | `str` dtype only holds strings | Convert the column or use `object` [what's new 3.0](https://pandas.pydata.org/docs/whatsnew/v3.0.0.html#dedicated-string-data-type-by-default) |
| Epoch integers 1000x smaller after upgrade | High | Datetime resolution is no longer always `ns` | `as_unit("ns")` or `to_numpy` with explicit unit [what's new 3.0](https://pandas.pydata.org/docs/whatsnew/v3.0.0.html#datetime-timedelta-resolution-inference) |

## Bad practices
| Instead of | Do | Why |
|---|---|---|
| `df[df.a > 0]["b"] = 1` | `df.loc[df.a > 0, "b"] = 1` | Chained assignment does nothing in 3.0 |
| `for _, row in df.iterrows()` for math | Column operations; `itertuples()` if a loop is unavoidable | Per-row Series, dtype upcasting |
| `df.apply(f, axis=1)` for simple arithmetic | `df["a"] * df["b"]` | Vectorised path is far faster |
| `merge` without checking keys | `merge(..., validate=..., indicator=True)` | Duplicate keys inflate rows |
| `x == np.nan`, `== pd.NA` | `isna()`, `notna()` | NaN never equals NaN; NA propagates |
| `if df["a"]:` / `and` between masks | `.any()`, `(m1) & (m2)` | Ambiguous truth value |
| `np.random.seed(0)` + global draws | `rng = np.random.default_rng(0)` passed explicitly | Global state, hidden coupling |
| `np.float_`, `np.NaN`, `np.array(x, copy=False)` | `np.float64`, `np.nan`, `np.asarray(x)` | Removed or changed in NumPy 2 |
| `a == b` on floats | `np.isclose(a, b, rtol=..., atol=...)` | Representation error |
| Parsing dates with `format="mixed"` / guessing | Explicit `format=` and `utc=True` where offsets vary | Ambiguous day/month and offsets |
| Storing lists in cells | `explode()` or a long table | Not hashable; unusable as keys [gotchas](https://pandas.pydata.org/docs/user_guide/gotchas.html#storing-lists-inside-a-dataframe-or-series) |

## Edge cases
- Functional: `cumsum`/`cumprod` skip NA but keep it in the output; `sum()` of empty or all-NA is `0` and `prod()` is `1`. [calculations](https://pandas.pydata.org/docs/user_guide/missing_data.html#calculations-with-missing-data)
- Functional: in 3.0 `value_counts(sort=False)` keeps input order, and `concat(sort=False)` with all-DatetimeIndex inputs keeps input order. [what's new 3.0](https://pandas.pydata.org/docs/whatsnew/v3.0.0.html)
- Functional: nullable float arithmetic producing `NaN` (such as `0/0`) now yields `<NA>` in 3.0. [what's new 3.0](https://pandas.pydata.org/docs/whatsnew/v3.0.0.html#changed-treatment-of-nan-values-in-pyarrow-and-numpy-nullable-floating-dtypes)
- Functional: fixed-width NumPy strings (`U5`) truncate longer values silently. [NumPy types](https://numpy.org/doc/stable/user/basics.types.html#data-types-for-strings-and-bytes)
- Functional: month/quarter/year aliases `M`, `Q`, `Y` were removed in 3.0 as offset aliases (`date_range`, `resample`); use `ME`, `QE`, `YE` there (`Period` keeps `M`, `Q`, `Y`). [what's new 3.0](https://pandas.pydata.org/docs/whatsnew/v3.0.0.html)
- Functional: a UDF given to `apply`/`transform` that mutates its input can fail; mutate a copy. [gotchas](https://pandas.pydata.org/docs/user_guide/gotchas.html#mutating-with-user-defined-function-udf-methods)
- Non-functional: `Generator` streams are not guaranteed identical across NumPy versions; record the NumPy version with a seed, or store the data. [Generator](https://numpy.org/doc/stable/reference/random/generator.html)
- Non-functional: pandas 3.0 requires Python 3.11+ and NumPy 1.26+; upgrade to 2.3 first and clear deprecation warnings. [what's new 3.0](https://pandas.pydata.org/docs/whatsnew/v3.0.0.html#increased-minimum-version-for-python)
- Non-functional: pandas 3.0 timezones default to `zoneinfo`, not `pytz`; DST errors are `ValueError`. [what's new 3.0](https://pandas.pydata.org/docs/whatsnew/v3.0.0.html#time-zones-are-now-represented-by-standard-library-zoneinfo-instead-of-pytz-by-default)
- Non-functional: on Windows the NumPy default integer is 64-bit since 2.0 (was 32-bit); compiled code expecting `long` needs an explicit cast. [NumPy 2 migration](https://numpy.org/doc/stable/numpy_2_0_migration_guide.html#windows-default-integer)
- UX/UI: round or format floats only for display (`format(x, ".2f")`); keep full precision in the data. [floating point](https://docs.python.org/3/tutorial/floatingpoint.html)
- Architecture: for exact decimal money use `Decimal` columns with `object` dtype or integer cents, not float64. [decimal](https://docs.python.org/3/library/decimal.html)
- Architecture: `longdouble` is `float64` on MSVC/Windows; do not rely on extended precision. [NumPy types](https://numpy.org/doc/stable/user/basics.types.html#extended-precision)

## Verify
- Migrate to pandas 3 by first running the test suite on pandas 2.3 with deprecation warnings enabled and fixing them. [what's new 3.0](https://pandas.pydata.org/docs/whatsnew/v3.0.0.html)
- Ruff rule `NPY201` finds NumPy 2 removals automatically (`ruff>=0.4.8`). [NumPy 2 migration](https://numpy.org/doc/stable/numpy_2_0_migration_guide.html#automated-fixes)
- Run tests with `-W error` so `FutureWarning`/`DeprecationWarning` from pandas and NumPy fail the build; see [testing](../cross-cutting/testing.md).
- Assert merge cardinality (`validate=`) and row counts after joins; check `df.dtypes` and `df.isna().sum()` at pipeline boundaries. [merge](https://pandas.pydata.org/docs/user_guide/merging.html#merge-key-uniqueness)
- Check `.base` when aliasing is in doubt: a view returns the original array, a copy returns `None`. [copies and views](https://numpy.org/doc/stable/user/basics.copies.html)
