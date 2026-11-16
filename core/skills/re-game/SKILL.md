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
| other or custom | `re-native` on the executable; formats below | |

## File formats
1. Collect samples (several files of the same type, a small and a large one).
2. Read headers with a hex viewer (ImHex) and `triage.py`; write the layout as a table (offset, size, type, meaning, evidence) in `FINDINGS.md`.
3. Confirm each field by changing it in a copy and observing the effect, or by finding the code that reads it (`re-native`).
4. Write a small parser script in `<temp>` and check it round-trips every sample byte for byte before the layout becomes a requirement.

## Console disc and ROM images
Only images the owner dumped from their own media; never download images or BIOS files. Identify the platform and executable with `triage.py`, read the executable with `re-native` (Ghidra with the platform's processor module), and use an emulator with a debugger as ground truth for behaviour.

## Ground truth
Measure behaviour in the running game or an emulator (frame timing, values, outputs) and record it as `measured`; a reimplementation's acceptance criteria compare against these numbers (skill `re-spec`).
