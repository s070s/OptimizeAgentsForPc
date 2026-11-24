'use strict';
// PermissionRequest: runs only when Claude Code is about to show a permission dialog. Bypass permissions mode and plan
// mode approve every such dialog (owner, 2026-11-24: plan mode runs without asking, for a subagent's calls too). What
// keeps plan mode from changing things is not a dialog: Claude Code tells the model to change no file but the plan
// file, pre-edit-write.js refuses an edit outside the config dir and the temp folder there (client.json
// readOnlyModes), and pre-bash.js refuses the ask-first commands until the plan is approved. Questions and the plan
// approval are not permissions, so they always show.

const HOOK = 'permission-request';
const lib = require('./boot').loadLib(HOOK, 'note');
// the modes that approve every permission dialog
const APPROVING_MODES = new Set(['bypassPermissions', 'plan']);
// the user's own decisions, never approved by a mode: every question tool of client.json and the plan approval
const ALWAYS_SHOWN_TOOLS = new Set([...(lib.client.questionTools || []).map(tool => tool.name), 'ExitPlanMode']);

function approves(mode, toolName) {
  if (typeof toolName !== 'string' || toolName === '' || ALWAYS_SHOWN_TOOLS.has(toolName)) return false;
  return APPROVING_MODES.has(mode);
}

lib.main(HOOK, input => {
  const mode = lib.field(input, 'permission_mode');
  const toolName = lib.field(input, 'tool_name');
  if (!approves(mode, toolName)) return;
  // mode and tool only: the tool input may hold secrets
  lib.log(HOOK, `approved ${toolName} in ${mode} mode`);
  lib.writeOut(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
  }));
});
