'use strict';
// PermissionRequest: runs only when Claude Code is about to show a permission dialog. Bypass permissions mode approves
// every such dialog; plan mode approves all but edits (plan mode keeps its own edit block, and pre-bash.js refuses the
// commands that change things there). Questions and the plan approval are not permissions, so they always show.
const fs = require('fs');
const os = require('os');
const path = require('path');
fs.mkdirSync(path.join(os.tmpdir(), 'claude'), { recursive: true });
const lib = require('./lib');

const HOOK = 'permission-request';
const BYPASS_MODE = 'bypassPermissions';
const PLAN_MODE = 'plan';
// the user's own decisions, never approved by a mode
const ALWAYS_SHOWN_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

function approves(mode, toolName) {
  if (typeof toolName !== 'string' || toolName === '' || ALWAYS_SHOWN_TOOLS.has(toolName)) return false;
  if (mode === BYPASS_MODE) return true;
  return mode === PLAN_MODE && !EDIT_TOOLS.has(toolName);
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
