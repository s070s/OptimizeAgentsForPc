# Adapter: CyberJank

Beat Em Up breakpoint self-test through browser-gate (the game is served by the project's preview server; `<worktree>` is the worktree folder in its URL):
```
node {{agents:config-dir}}/scripts/heavy.mjs -- node {{agents:config-dir}}/scripts/browser-gate.mjs \
  --url "http://localhost:8765/<worktree>/Beat%20Em%20Up/breakpoint.html?nointro" \
  --ready "window.BREAKPOINT && BREAKPOINT.diagnostics().state === 'MENU'" \
  --run "BREAKPOINT.selfTest()" --timeout 600
```
`--timeout 600`: the measured Chrome run is about 8-9 minutes for 790-804 tests, plus page load; the default 60 s would stop it.
