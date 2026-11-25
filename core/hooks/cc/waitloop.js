'use strict';
// The words of a sleep-based wait loop, as source text of regular expressions: one copy for the shell guard
// (pre-bash.js) and the sweep (sweep.js), so a form one of them knows is never missed by the other.

// Where a statement starts: a wait word there is a wait (rg -c sleep "$f" in a loop only names the word).
// Also a loop condition (while sleep 5), a negation, a backtick, and a path before the command (/usr/bin/sleep).
const STATEMENT_START = String.raw`(?:^|[;&|\n({!` + '`' + String.raw`]|\b(?:do|then|else|while|until|time))\s*(?:(?:command|builtin|env|exec)\s+)?(?:[\w.~:/\\-]*[/\\])?`;
// the commands that wait: sleep, Start-Sleep, ping -n, Wait-Event, timeout /t
const WAIT_COMMANDS = String.raw`(?:start-)?sleep\b|ping(?:\.exe)?\s+-n\b|wait-event\b|timeout(?:\.exe)?\s+\/t\b`;
// [Threading.Thread]::Sleep(600000)
const THREAD_SLEEP_CALL_START = String.raw`\[\s*(?:system\.)?threading\.thread\s*\]::sleep\(`;

module.exports = { STATEMENT_START, THREAD_SLEEP_CALL_START, WAIT_COMMANDS };
