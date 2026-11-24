---
name: re-game
description: "RE: game engines, assets, formats, console images."
---

# Reverse engineering: games and data formats

Scope, guardrails and evidence rules: skill `re-start`. Work only on copies of games the owner owns; game files, extracted assets and save data never go into the repo. Single-player and offline only: no online cheats, no anti-cheat or copy-protection work.

## Engine first
`app_inspect.py <game folder>` (skill `re-triage`) names the engine and version. Then:
| Engine | Tool (see `re-start/tools.md`) | What you get |
|---|---|---|
| Unity, Mono | ILSpy on `Managed/Assembly-CSharp.dll` | game logic as C# |
| Unity, IL2CPP | Il2CppDumper or Cpp2IL on `GameAssembly.dll` + `global-metadata.dat` | type and method names, then `re-native` |
| Unity assets | AssetRipper | scenes, meshes, textures, audio |
| Godot | GDRE Tools | project files, scripts |
| Unreal | `re-native` on the executable; assets with the engine version's own tools | |
| GameMaker | UndertaleModTool on `data.win` | scripts, objects, sprites |
| Ren'Py | unrpa, unrpyc | scripts and archives |
| RPG Maker MV/MZ | read `js/` and `data/*.json` directly | plain JavaScript and data |
| Love2D | `7z x` on the .love zip or the exe | Lua sources |
| Cocos2d-x, Defold, Flutter | `re-native` on the engine library or snapshot (blutter for Flutter `libapp.so`) | native code, scripts |
| other or custom | `re-native` on the executable; data files: `re-start/references/file-formats.md` | |

## Data file formats
Any data file, game or not: method in `re-start/references/file-formats.md` (layout table, round-trip parser, unknown-format route).

## Console disc and ROM images
Only images the owner dumped from their own media; never download images or BIOS files. Identify the platform and executable with `triage.py`; per platform CPU, Ghidra module, emulator debugger and where the executable sits: `references/consoles.md`. Read the executable with `re-native`, and use the emulator's debugger as ground truth for behaviour.

## Ground truth
Measure behaviour in the running game or an emulator (frame timing, values, outputs) and record it as `measured`; a reimplementation's acceptance criteria compare against these numbers (skill `re-spec`).
