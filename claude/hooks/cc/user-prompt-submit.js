'use strict';
// UserPromptSubmit: one line with the local time and the time since the session started.
const fs = require('fs');
const os = require('os');
const path = require('path');
fs.mkdirSync(path.join(os.tmpdir(), 'claude'), { recursive: true });
const lib = require('./lib');

lib.main('user-prompt-submit', input => {
  const now = new Date();
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const startFile = lib.startFilePath(lib.field(input, 'session_id'));
  let startSeconds = nowSeconds;
  if (startFile) {
    if (fs.existsSync(startFile)) {
      const stored = lib.readStartSeconds(startFile);
      if (stored !== null) startSeconds = stored;
    } else {
      fs.writeFileSync(startFile, String(nowSeconds));
    }
  }
  const elapsedSeconds = Math.max(0, nowSeconds - startSeconds);
  lib.writeOut(`now ${lib.localIso(now)} | session elapsed (wall clock, incl. idle) ${lib.formatDuration(elapsedSeconds)}\n`);
});
