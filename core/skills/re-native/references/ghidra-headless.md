# Ghidra headless

- Needs Ghidra (zip from https://github.com/NationalSecurityAgency/ghidra/releases, not in winget) and a JDK 21 or later (toolkit item `openjdk21`: the newest Microsoft OpenJDK LTS, e.g. `winget install -e --id Microsoft.OpenJDK.25`). Unzip Ghidra outside the repo; `analyzeHeadless.bat` is in its `support` folder. `check_tools.py --ghidra-dir <folder>` finds a non-standard location.
- Projects, exports and logs go under `<temp>/re/<target>/`; delete the project folder when the target is done.
- Analysis is CPU-heavy and takes minutes on a large file: run it as `node {{agents:config-dir}}/scripts/heavy.mjs -- "<ghidra>/support/analyzeHeadless.bat" ...` (or in the background), never in a foreground shell that a tool timeout can kill (the Ghidra child would keep running and lock the project). Add `-analysisTimeoutPerFile <seconds>` to the command, and `-deleteProject` at the end when no re-run with `-process` is planned.
- Java post-script (preferred; works with plain `analyzeHeadless`):
  `"<ghidra>/support/analyzeHeadless.bat" "<temp>/re/<target>/ghidra" proj -import "<target>" -scriptPath "{{agents:skills-dir}}/re-native/scripts" -postScript DecompileExport.java "<temp>/re/<target>/decompiled.c"` (optional after the out file, in this order: name filter, max functions, max seconds; `""` as the name filter means no filter, so a limit alone needs `""` before it; default 1200 s, then no new function starts and the footer says `stopped: time budget`)
- `analyzeHeadless` exits 0 even when the post-script fails: check that the output file ends with the "exported N functions" footer.
- Python post-script (`decompile_export.py`): same arguments, but Ghidra 12 and later run Python scripts only through `pyghidraRun -H ...`.
- Re-run on an already imported program: `-process <program name> -noanalysis` instead of `-import`.
- Large binaries: pass a name filter or a function limit (default 4000) and export in parts; the orientation pass covers only the filtered functions. The output file is flushed every 50 functions and progress lines print every 100.
