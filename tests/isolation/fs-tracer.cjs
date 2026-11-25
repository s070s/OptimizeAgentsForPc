'use strict';
// Loaded into every Node process of a hook run with NODE_OPTIONS=--require <this file> (tests/isolation/dynamic.test.mjs).
// Logs every path the process touches to the file AGENTS_FS_TRACE_LOG names, one JSON line per call:
//   { pid, op, kind, path, caller } an fs call (sync, callback and promise forms); kind is read, write, mkdir, remove
//                                  or probe (stat, exists, access, realpath); an open reads or writes by its flags;
//                                  caller is the first file on the stack outside this one
//   { pid, op: 'load', kind, path } a module file require() or import loads
//   { pid, op, kind: 'spawn', cwd, paths, command, node, traced, child } a child process: its working folder, its
//                                  absolute-path arguments, its whole command text (exec forms included), whether it
//                                  is Node and whether its environment still loads this tracer, and (for one that
//                                  runs on) its PID, so the test can wait for it
//   { pid, op: 'exit', kind: 'exit' } the process ends
// Child processes inherit NODE_OPTIONS and AGENTS_FS_TRACE_LOG, so the guard scripts an adapter starts log to the same
// file. The tracer writes with the original fs functions and never logs its own log file.
const fs = require('fs');
const fsPromises = require('fs/promises');
const childProcess = require('child_process');
const nodeModule = require('module');
const path = require('path');
const { fileURLToPath } = require('url');

const LOG_ENV = 'AGENTS_FS_TRACE_LOG';
// method name -> kind; the Sync forms and fs.promises get the same kind
const FS_METHODS = {
  readFile: 'read', readdir: 'read', opendir: 'read', readlink: 'read', createReadStream: 'read', openAsBlob: 'read',
  watch: 'read', watchFile: 'read', glob: 'read',
  writeFile: 'write', appendFile: 'write', createWriteStream: 'write', truncate: 'write', utimes: 'write',
  lutimes: 'write', chmod: 'write', chown: 'write', lchown: 'write', mkdtemp: 'write', mkdtempDisposable: 'write',
  rename: 'write', copyFile: 'write', cp: 'write', symlink: 'write', link: 'write',
  mkdir: 'mkdir',
  rm: 'remove', rmdir: 'remove', unlink: 'remove',
  open: 'open',
  stat: 'probe', lstat: 'probe', statfs: 'probe', access: 'probe', exists: 'probe', realpath: 'probe',
};
// glob and globSync list the folders their patterns and their cwd option name
const GLOB_METHODS = new Set(['glob']);
// methods whose second argument is a path too (source and target)
const TWO_PATH_METHODS = new Set(['rename', 'copyFile', 'cp', 'symlink', 'link']);
const SPAWN_METHODS = ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork', 'exec', 'execSync'];
// exec and execSync take one command text that a shell runs
const SHELL_TEXT_METHODS = new Set(['exec', 'execSync']);
// a Windows absolute path (drive or UNC)
const ABSOLUTE_ARGUMENT = /^(?:[A-Za-z]:[\\/]|\\\\)/;
const NODE_PROGRAM = /^node(\.exe)?$/i;
// properties of a function that a wrapper must not copy
const FUNCTION_OWN_KEYS = new Set(['length', 'name', 'prototype', 'arguments', 'caller']);

const logFile = process.env[LOG_ENV] ? path.resolve(process.env[LOG_ENV]) : null;
const appendOriginal = fs.appendFileSync;
// inside a traced call, the calls it makes itself (readFileSync -> openSync) are not logged again
let depth = 0;

const sameFile = (left, right) => left.toLowerCase() === right.toLowerCase();

function writeRecord(record) {
  try {
    depth += 1;
    appendOriginal(logFile, `${JSON.stringify({ pid: process.pid, ...record })}\n`);
  } catch {
    // tracing must never break the traced process
  } finally {
    depth -= 1;
  }
}

// The first file on the call stack that is neither this tracer nor Node's own code.
function callerFile() {
  const originalPrepare = Error.prepareStackTrace;
  const originalLimit = Error.stackTraceLimit;
  try {
    Error.prepareStackTrace = (holder, frames) => frames;
    Error.stackTraceLimit = 30;
    const holder = {};
    Error.captureStackTrace(holder, callerFile);
    for (const frame of holder.stack) {
      const file = frame.getFileName();
      if (!file || file.startsWith('node:')) continue;
      const filePath = file.startsWith('file:') ? fileURLToPath(file) : file;
      if (!sameFile(filePath, __filename)) return filePath;
    }
  } catch {
    // no caller then
  } finally {
    Error.prepareStackTrace = originalPrepare;
    Error.stackTraceLimit = originalLimit;
  }
  return null;
}

// The absolute path of an fs path argument (text, Buffer or file: URL); null for a file descriptor or anything else.
function pathOf(value) {
  try {
    if (typeof value === 'string') return path.resolve(value);
    if (Buffer.isBuffer(value)) return path.resolve(value.toString('utf8'));
    if (value instanceof URL && value.protocol === 'file:') return fileURLToPath(value);
  } catch {
    return null;
  }
  return null;
}

// The folder a glob pattern starts in: its leading segments up to the first one with a glob character (*?[{).
function patternFolder(pattern) {
  const segments = pattern.split(/[\\/]/);
  const plain = [];
  for (const segment of segments) {
    if (/[*?[{]/.test(segment)) break;
    plain.push(segment);
  }
  return plain.length === segments.length ? pattern : plain.join('/') || '/';
}

// What a glob call names: its cwd option (the process cwd when none) and the folder each pattern starts in, resolved
// against that cwd (a relative pattern such as ../../.codex/** reaches another folder).
function globArguments(args) {
  const patterns = Array.isArray(args[0]) ? args[0] : [args[0]];
  const options = args[1] && typeof args[1] === 'object' ? args[1] : {};
  const cwd = pathOf(options.cwd === undefined ? '.' : options.cwd);
  const folders = patterns.filter(pattern => typeof pattern === 'string')
    .map(pattern => (cwd ? path.resolve(cwd, patternFolder(pattern)) : patternFolder(pattern)));
  return [options.cwd === undefined ? '.' : options.cwd, ...folders];
}

function logPaths(op, kind, values) {
  const caller = callerFile();
  for (const value of values) {
    const absolute = pathOf(value);
    if (absolute && !sameFile(absolute, logFile)) writeRecord({ op, kind, path: absolute, caller });
  }
}

// An open for reading only ('r', 'rs', O_RDONLY or no flags) reads; any other open writes.
function openKind(flags) {
  if (flags === undefined || flags === null || flags === 'r' || flags === 'rs' || flags === fs.constants.O_RDONLY) return 'read';
  return typeof flags === 'function' ? 'read' : 'write';
}

function copyOwnProperties(from, to) {
  for (const key of Reflect.ownKeys(from)) {
    if (!FUNCTION_OWN_KEYS.has(key)) Object.defineProperty(to, key, Object.getOwnPropertyDescriptor(from, key));
  }
}

// The arguments of an fs call that name paths.
function tracedArguments(method, args) {
  if (GLOB_METHODS.has(method)) return globArguments(args);
  return TWO_PATH_METHODS.has(method) ? args.slice(0, 2) : args.slice(0, 1);
}

function wrapFsMethod(target, name, kind, op = name) {
  const original = target[name];
  if (typeof original !== 'function') return;
  const wrapper = function tracedFsCall(...args) {
    const callKind = kind === 'open' ? openKind(args[1]) : kind;
    if (depth === 0) logPaths(op, callKind, tracedArguments(name.replace(/Sync$/, ''), args));
    depth += 1;
    try {
      return original.apply(this, args);
    } finally {
      depth -= 1;
    }
  };
  copyOwnProperties(original, wrapper);
  target[name] = wrapper;
}

function wrapFileSystem() {
  for (const [name, kind] of Object.entries(FS_METHODS)) {
    wrapFsMethod(fs, name, kind);
    wrapFsMethod(fs, `${name}Sync`, kind);
    wrapFsMethod(fsPromises, name, kind);
  }
  // realpath.native and realpathSync.native are separate functions
  for (const name of ['realpath', 'realpathSync']) wrapFsMethod(fs[name], 'native', 'probe', `${name}.native`);
}

// True when an environment still loads this tracer into a Node child and names the log file.
function loadsTracer(env) {
  const keys = Object.keys(env);
  const value = name => env[keys.find(key => key.toUpperCase() === name)];
  return String(value('NODE_OPTIONS') || '').replace(/\\/g, '/').includes(path.basename(__filename)) && Boolean(value(LOG_ENV));
}

// What a child_process call starts: (file, args?, options?) or, for exec/execSync, (command, options?, callback?).
function spawnDetails(name, args) {
  const [command, second, third] = args;
  const argumentList = Array.isArray(second) ? second : [];
  const optionsArgument = Array.isArray(second) ? third : second;
  const options = optionsArgument && typeof optionsArgument === 'object' ? optionsArgument : {};
  const words = [command, ...argumentList].filter(word => typeof word === 'string');
  const program = typeof command === 'string' ? command : '';
  const isNode = name === 'fork' || sameFile(program, process.execPath) || NODE_PROGRAM.test(path.basename(program));
  return {
    cwd: path.resolve(typeof options.cwd === 'string' ? options.cwd : process.cwd()),
    paths: SHELL_TEXT_METHODS.has(name) ? [] : words.filter(word => ABSOLUTE_ARGUMENT.test(word)).map(word => path.resolve(word)),
    command: words.join(' '),
    // a shell command text may start node too: the test reads its text, and only a direct Node child is checked here
    node: !SHELL_TEXT_METHODS.has(name) && isNode,
    traced: loadsTracer(options.env || process.env),
  };
}

function wrapChildProcess() {
  for (const name of SPAWN_METHODS) {
    const original = childProcess[name];
    if (typeof original !== 'function') continue;
    const wrapper = function tracedSpawn(...args) {
      const details = spawnDetails(name, args);
      let result;
      try {
        result = original.apply(this, args);
        return result;
      } finally {
        // also when the call throws (a Sync child that exits non-zero, a program that cannot start)
        const child = result && typeof result.pid === 'number' && !name.endsWith('Sync') ? result.pid : null;
        writeRecord({ op: name, kind: 'spawn', ...details, child });
      }
    };
    copyOwnProperties(original, wrapper);
    childProcess[name] = wrapper;
  }
}

// Every module file require() and import load, through the module loader's own hooks.
function traceModuleLoads() {
  if (typeof nodeModule.registerHooks !== 'function') return;
  nodeModule.registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context);
      if (resolved && typeof resolved.url === 'string' && resolved.url.startsWith('file:')) {
        writeRecord({ op: 'load', kind: 'read', path: fileURLToPath(resolved.url) });
      }
      return resolved;
    },
  });
}

if (logFile) {
  wrapFileSystem();
  wrapChildProcess();
  traceModuleLoads();
  // ES modules that import named fs or child_process functions see the wrappers too
  nodeModule.syncBuiltinESMExports();
  // the test counts a child PID with this record as finished, so a reused PID is never waited for or stopped
  process.on('exit', () => writeRecord({ op: 'exit', kind: 'exit' }));
}
