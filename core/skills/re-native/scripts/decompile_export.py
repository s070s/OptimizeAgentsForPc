# Copyright 2026 reverse-engineering skill contributors
# (https://github.com/EncidXVII/claude-reverse-engineering-skill). Licensed under the Apache
# License, Version 2.0; the full text is in docs/THIRD-PARTY-NOTICES.md of OptimizeAgentsForPc.
# Modified for OptimizeAgentsForPc, 2026-11-16: licence header added, the setup pointer names
# skill re-native. 2026-11-24: aligned with DecompileExport.java (imports as library!name capped at 600,
# defined strings by hasStringValue, max_funcs counted after the filter, time budget, progress, flush,
# orientation over the filtered functions); tests/core/re-scripts.test.mjs compares the two.
#
# Ghidra headless post-script: export decompiled C + a program map to a text file.
#
# Why this exists: an agent working through a shell can't click around a GUI.
# This runs Ghidra's decompiler over every function (or a filtered subset) and
# writes plain C to one file you can read in slices with sed/grep. It also writes
# a compact program map (entry points, imports, strings) so you can
# orient before reading code.
#
# This is the PyGhidra variant of DecompileExport.java. Ghidra 12+ runs .py
# scripts only when launched through PyGhidra (Jython is an optional extension),
# so prefer DecompileExport.java with plain analyzeHeadless. Syntax stays
# Jython-2.7-compatible for older Ghidra installs that still use Jython.
#
# Run it under PyGhidra (see references/ghidra-headless.md of skill re-native):
#
#   pyghidraRun -H <proj_dir> <proj_name> -import <target> \
#       -scriptPath <this_dir> -postScript decompile_export.py <out_file> [name_filter] [max_funcs] [max_seconds]
#
# Args (from getScriptArgs()):
#   out_file    required  where to write the export
#   name_filter optional  only functions whose name contains this (case-insensitive)
#   max_funcs   optional  stop after this many functions (default 4000; keeps output sane)
#   max_seconds optional  start no new function after this many seconds (default 1200); the footer says so
#
# @category Analysis

import codecs
import re
import time

from ghidra.app.decompiler import DecompInterface
from ghidra.util.task import ConsoleTaskMonitor

DEFAULT_MAX_FUNCS = 4000
DEFAULT_MAX_SECONDS = 1200
PROGRESS_EVERY = 100
FLUSH_EVERY = 50
MAX_IMPORTS_SHOWN = 600
MAX_STRINGS_SHOWN = 400

# API families worth knowing before reading code (same list as DecompileExport.java).
API_GROUPS = [
    ("network", r"socket|connect|send|recv|sendto|recvfrom|wsa.*|internet.*|winhttp.*|httpsendrequest.*|urldownload.*|curl_.*|getaddrinfo.*|gethostbyname"),
    ("crypto", r"crypt.*|bcrypt.*|ncrypt.*|evp_.*|aes_.*|sha\d*_.*|md5_.*|rsa_.*|ssl_.*"),
    ("process", r"createprocess.*|shellexecute.*|winexec|system|execv.*|execl.*|fork|posix_spawn.*|popen"),
    ("files", r"createfile.*|readfile|writefile|deletefile.*|movefile.*|copyfile.*|fopen.*|unlink|findfirstfile.*"),
    ("registry", r"regsetvalue.*|regsetkey.*|reg(open|create|query|delete|enum).*"),
    ("dynamic loading", r"loadlibrary.*|getprocaddress|dlopen|dlsym|ldrloaddll"),
    ("memory / injection", r"virtualalloc.*|virtualprotect.*|writeprocessmemory|createremotethread.*|mprotect|mmap"),
]


# Compiler/runtime plumbing that tops every "most called" list but says nothing about the app.
RUNTIME_HELPER = re.compile(r"(?:_guard_.*|__security_.*|_?_?chkstk|__?RTC_.*|__GSHandlerCheck.*|"
                            r"__C_specific_handler|_?memset|_?memcpy|_?memmove|_?memcmp|_?str(len|cmp|cpy|ncmp)|"
                            r"__stack_chk_fail|_?_?cxa_.*|operator.*)$", re.I)


def write_orientation(fh, fm, monitor, name_lc, deadline):
    """A map before the code: most-called functions, and who calls notable API families (filtered functions only)."""
    pats = [(name, re.compile("(?:%s)$" % rx, re.I)) for name, rx in API_GROUPS]
    called, users = [], dict((name, []) for name, _ in API_GROUPS)
    it = fm.getFunctions(True)
    while it.hasNext():
        f = it.next()
        if time.time() > deadline:
            fh.write("  (orientation stopped: time budget reached)\n")
            break
        if f.isThunk() or (name_lc is not None and name_lc not in f.getName().lower()):
            continue
        label = "%s @ %s" % (f.getName(), f.getEntryPoint().toString())
        if not RUNTIME_HELPER.match(f.getName()):
            called.append((f.getCallingFunctions(monitor).size(), label))
        names = []
        for callee in f.getCalledFunctions(monitor):
            target = callee.getThunkedFunction(True) if callee.isThunk() else callee
            names.append((target if target is not None else callee).getName())
        for gname, pat in pats:
            hits = []
            for n in names:
                if pat.match(n) and n not in hits:
                    hits.append(n)
            if hits and len(users[gname]) < 12:
                users[gname].append("%s  (%s)" % (label, ", ".join(hits)))
    called.sort(key=lambda c: -c[0])
    fh.write("-- MOST CALLED FUNCTIONS (likely helpers: name these first) --\n")
    for count, label in called[:15]:
        if count < 2:
            break
        fh.write("  %d callers  %s\n" % (count, label))
    fh.write("\n-- FUNCTIONS CALLING NOTABLE APIs (start reading here) --\n")
    any_hit = False
    for gname, _ in API_GROUPS:
        if users[gname]:
            any_hit = True
            fh.write("  [%s]\n" % gname)
            for s in users[gname]:
                fh.write("    %s\n" % s)
    if not any_hit:
        fh.write("  (none matched; statically linked or obfuscated imports)\n")
    fh.write("\n")


def _getarg(args, i, default):
    return args[i] if len(args) > i and args[i] != "" else default


def main():
    args = getScriptArgs()  # noqa: F821  (injected by Ghidra)
    if len(args) < 1:
        print("decompile_export: missing output path argument; nothing written")
        return

    out_path = args[0]
    name_filter = _getarg(args, 1, None)
    try:
        max_funcs = int(_getarg(args, 2, str(DEFAULT_MAX_FUNCS)))
    except ValueError:
        max_funcs = DEFAULT_MAX_FUNCS
    try:
        max_seconds = int(_getarg(args, 3, str(DEFAULT_MAX_SECONDS)))
    except ValueError:
        max_seconds = DEFAULT_MAX_SECONDS
    deadline = time.time() + max_seconds

    program = currentProgram  # noqa: F821
    name_lc = name_filter.lower() if name_filter else None

    # codecs.open, not open(): under Jython 2.7 a plain text file encodes as ASCII,
    # so the first non-ASCII string or decompiled literal would raise and abort the
    # export. codecs.open writes UTF-8 in both Jython and CPython 3.
    fh = codecs.open(out_path, "w", "utf-8", "replace")
    try:
        # ---- header / program map -------------------------------------------
        fh.write("=" * 72 + "\n")
        fh.write("GHIDRA DECOMPILE EXPORT\n")
        fh.write("program : %s\n" % program.getName())
        fh.write("language: %s\n" % program.getLanguageID())
        fh.write("compiler: %s\n" % program.getCompilerSpec().getCompilerSpecID())
        img = program.getImageBase()
        fh.write("imagebase: %s\n" % (img.toString() if img is not None else "?"))
        if name_filter:
            fh.write("filter  : name contains '%s'\n" % name_filter)
        fh.write("=" * 72 + "\n\n")

        # entry points
        st = program.getSymbolTable()
        fh.write("-- ENTRY POINTS --\n")
        count = 0
        for addr in st.getExternalEntryPointIterator():
            sym = st.getPrimarySymbol(addr)
            label = sym.getName() if sym is not None else "?"
            fh.write("  %s  %s\n" % (addr.toString(), label))
            count += 1
            if count >= 200:
                fh.write("  ... (truncated)\n")
                break
        fh.write("\n")

        # imports (external functions), with the library each comes from
        fm = program.getFunctionManager()
        ext_names = []
        ext_iter = fm.getExternalFunctions()
        while ext_iter.hasNext():
            ext_func = ext_iter.next()
            location = ext_func.getExternalLocation()
            lib = location.getLibraryName() + "!" if location is not None and location.getLibraryName() is not None else ""
            ext_names.append(lib + ext_func.getName())
        imports = sorted(set(ext_names))
        fh.write("-- IMPORTS (%d) --\n" % len(imports))
        for n in imports[:MAX_IMPORTS_SHOWN]:
            fh.write("  %s\n" % n)
        if len(imports) > MAX_IMPORTS_SHOWN:
            fh.write("  ... (truncated)\n")
        fh.write("\n")

        # defined strings (data) -- cheap, high-value context
        fh.write("-- DEFINED STRINGS (first %d) --\n" % MAX_STRINGS_SHOWN)
        listing = program.getListing()
        data_iter = listing.getDefinedData(True)
        s_count = 0
        while data_iter.hasNext() and s_count < MAX_STRINGS_SHOWN:
            d = data_iter.next()
            if not d.hasStringValue():
                continue
            val = d.getDefaultValueRepresentation()
            if val and len(val) > 4:
                if len(val) > 120:
                    val = val[:120] + "..."
                fh.write("  %s  %s\n" % (d.getAddress().toString(), val))
                s_count += 1
        fh.write("\n")

        # ---- decompiled functions -------------------------------------------
        decomp = DecompInterface()
        decomp.openProgram(program)
        monitor = ConsoleTaskMonitor()
        write_orientation(fh, fm, monitor, name_lc, deadline)
        fh.flush()

        fh.write("=" * 72 + "\n")
        fh.write("DECOMPILED FUNCTIONS\n")
        fh.write("=" * 72 + "\n")

        func_iter = fm.getFunctions(True)  # True = forward address order
        done = 0
        skipped = 0
        total = fm.getFunctionCount()
        stop_reason = None
        for func in func_iter:
            if time.time() > deadline:
                stop_reason = "time budget of %d s reached" % max_seconds
                break
            fname = func.getName()
            if name_lc is not None and name_lc not in fname.lower():
                continue
            if func.isThunk():
                skipped += 1
                continue
            if done >= max_funcs:
                fh.write("\n/* reached max_funcs=%d; stopping */\n" % max_funcs)
                break
            entry = func.getEntryPoint().toString()
            fh.write("\n/* ---- %s @ %s ---- */\n" % (fname, entry))
            try:
                res = decomp.decompileFunction(func, 60, monitor)
                if res is not None and res.decompileCompleted():
                    fh.write(res.getDecompiledFunction().getC())
                else:
                    msg = res.getErrorMessage() if res is not None else "no result"
                    fh.write("/* decompilation failed: %s */\n" % msg)
            except Exception as e:
                fh.write("/* exception: %s */\n" % str(e))
            done += 1
            if done % FLUSH_EVERY == 0:
                fh.flush()
            if done % PROGRESS_EVERY == 0:
                print("decompile_export: done %d of at most %d" % (done, total))

        if stop_reason is not None:
            fh.write("\n/* stopped: %s, %d done */" % (stop_reason, done))
        fh.write("\n/* exported %d functions (%d thunks skipped) */\n" % (done, skipped))
        decomp.dispose()
    finally:
        fh.close()

    print("decompile_export: wrote %s" % out_path)


# Portability: only syntax valid in both Jython 2.7 and CPython 3 -- print() with
# one argument, `except ... as e`, %-formatting -- so the file runs on old
# Jython-based Ghidra and on PyGhidra (verified on Ghidra 12.1.4 / pyghidra 3.1).

main()
