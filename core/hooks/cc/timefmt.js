'use strict';
// Times as the hooks show and store them: local ISO time, hh:mm:ss durations, the session start file.
const fs = require('fs');

// The start file holds epoch seconds; an older run stored a date text, which is parsed as a fallback.
// null when the file is gone or unreadable (the sweep or a lock can take it between a check and the read).
function readStartSeconds(startFile) {
  let content;
  try {
    content = fs.readFileSync(startFile, 'utf8').trim();
  } catch {
    return null;
  }
  if (/^\d+$/.test(content)) return Number.parseInt(content, 10);
  const parsed = Date.parse(content);
  return Number.isNaN(parsed) ? null : Math.floor(parsed / 1000);
}

function pad(number) {
  return String(number).padStart(2, '0');
}

function localIso(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatDuration(totalSeconds) {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

module.exports = {
  formatDuration,
  localIso,
  readStartSeconds,
};
