# Ghidra headless

- Needs Ghidra (zip from https://github.com/NationalSecurityAgency/ghidra/releases, not in winget) and a JDK 21 (`winget install -e --id Microsoft.OpenJDK.21`). Unzip Ghidra outside the repo; `analyzeHeadless.bat` is in its `support` folder. `check_tools.py --ghidra-dir <folder>` finds a non-standard location.
- Projects, exports and logs go under `<temp>/re/<target>/`; delete the project folder when the target is done.
- Java post-script (preferred; works with plain `analyzeHeadless`):
  `analyzeHeadless <project dir> <project name> -import <target> -scriptPath <scripts dir> -postScript DecompileExport.java <out file> [name filter] [max functions]`
- Python post-script (`decompile_export.py`): same arguments, but Ghidra 12 and later run Python scripts only through `pyghidraRun -H ...`.
- Re-run on an already imported program: `-process <program name> -noanalysis` instead of `-import`.
- Large binaries: pass a name filter or a function limit (default 4000) and export in parts.
