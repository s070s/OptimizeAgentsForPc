'use strict';
// The first line of every hook: loads lib.js, which reads client.json when it loads. When that file is missing or
// invalid no rule of the hook can run, so the hook says so instead of failing silently: a hook that guards a call
// refuses it, one whose output reaches the context prints the note there, and the others print it on stderr and let
// the session go on. Node built-ins only, and nothing that reads client.json, so this module itself always loads.
const fs = require('fs');

const STDOUT = 1;
const STDERR = 2;
const EXIT_BLOCK = 2;
// how each kind of hook reports the failure: the stream the note goes to and the exit code
const FAILURE_MODES = {
  // PreToolUse guards: exit 2 refuses the call and shows the note to the model
  refuse: { stream: STDERR, exitCode: EXIT_BLOCK },
  // PostToolUse: exit 2 shows the note to the model (the tool has already run)
  report: { stream: STDERR, exitCode: EXIT_BLOCK },
  // session start, prompt note: stdout goes into the context
  context: { stream: STDOUT, exitCode: 0 },
  // stop, sweep, permission dialogs: nothing is held up
  note: { stream: STDERR, exitCode: 0 },
};

function fail(failureMode, note) {
  const { stream, exitCode } = FAILURE_MODES[failureMode];
  try {
    fs.writeSync(stream, note);
  } catch {
    // a closed stderr must not turn the refusal into exit 1; the exit code still decides
  }
  process.exit(exitCode);
}

function loadLib(hookName, failureMode) {
  try {
    require('./client');
  } catch (error) {
    fail(failureMode, `hook ${hookName}: client.json missing or invalid (${error.message}). Use: reinstall this client.\n`);
  }
  // A temp folder that cannot be made or a missing module would otherwise exit 1, which lets the call run.
  try {
    require('./paths').ensureTempDir();
    return require('./lib');
  } catch (error) {
    return fail(failureMode, `hook ${hookName}: hooks folder incomplete or unusable (${error.message}). Use: reinstall this client.\n`);
  }
}

module.exports = { loadLib };
