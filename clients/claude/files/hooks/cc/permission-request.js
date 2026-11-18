'use strict';
// PermissionRequest: runs only when Claude Code is about to show a permission dialog. Bypass permissions mode approves
// every such dialog; plan mode approves only the tools that read (files, the web) and agents: a shell command or an
// MCP tool may change things (pre-bash.js refuses only the ask-first commands there), so its dialog shows, as an
// edit's does. Questions and the plan approval are not permissions, so they always show.

const HOOK = 'permission-request';
const lib = require('./boot').loadLib(HOOK, 'note');
const BYPASS_MODE = 'bypassPermissions';
const PLAN_MODE = 'plan';
// the user's own decisions, never approved by a mode: every question tool of client.json and the plan approval
const ALWAYS_SHOWN_TOOLS = new Set([...(lib.client.questionTools || []).map(tool => tool.name), 'ExitPlanMode']);
// the tools plan mode approves: they change nothing (an agent's own tool calls run in plan mode too)
const PLAN_APPROVED_TOOLS = new Set(['Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Agent']);

function approves(mode, toolName) {
  if (typeof toolName !== 'string' || toolName === '' || ALWAYS_SHOWN_TOOLS.has(toolName)) return false;
  if (mode === BYPASS_MODE) return true;
  return mode === PLAN_MODE && PLAN_APPROVED_TOOLS.has(toolName);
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
