'use strict';
// Loaded into every Node process of a hook run with NODE_OPTIONS=--require <this file> (tests/isolation/dynamic.test.mjs).
// Logs every path the process touches to the file AGENTS_FS_TRACE_LOG names, one JSON line per call:
//   { pid, op, kind, path }        an fs call (sync, callback and promise forms); kind is read, write, mkdir, remove
//                                  or probe (stat, exists, access, realpath); an open reads or writes by its flags
//   { pid, op: 'load', kind, path } a module file require() or import loads
//   { pid, op, kind: 'spawn', cwd, paths, child } a child process: its working folder, its absolute-path arguments
//                                  and (for one that runs on) its PID, so the test can wait for it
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
  writeFile: 'write', appendFile: 'write', createWriteStream: 'write', truncate: 'write', utimes: 'write',
  lutimes: 'write', chmod: 'write', chown: 'write', lchown: 'write', mkdtemp: 'write',
  rename: 'write', copyFile: 'write', cp: 'write', symlink: 'write', link: 'write',
  mkdir: 'mkdir',
  rm: 'remove', rmdir: 'remove', unlink: 'remove',
  open: 'open',
  stat: 'probe', lstat: 'probe', statfs: 'probe', access: 'probe', exists: 'probe', realpath: 'probe',
};
// methods whose second argument is a path too (source and target)
const TWO_PATH_METHODS = new Set(['rename', 'copyFile', 'cp', 'symlink', 'link']);
const SPAWN_METHODS = ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork', 'exec', 'execSync'];
// a Windows absolute path (drive or UNC): the only arguments of a child process read as paths
const ABSOLUTE_ARGUMENT = /^(?:[A-Za-z]:[\\/]|\\\\)/;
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

function logPaths(op, kind, values) {
  for (const value of values) {
    const absolute = pathOf(value);
    if (absolute && !sameFile(absolute, logFile)) writeRecord({ op, kind, path: absolute });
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

function wrapFsMethod(target, name, kind, op = name) {
  const original = target[name];
  if (typeof original !== 'function') return;
  const wrapper = function tracedFsCall(...args) {
    const callKind = kind === 'open' ? openKind(args[1]) : kind;
    if (depth === 0) logPaths(op, callKind, TWO_PATH_METHODS.has(name.replace(/Sync$/, '')) ? args.slice(0, 2) : args.slice(0, 1));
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

// The arguments list of a child_process call: (file, args?, options?) or (command, options?) for exec/execSync.
function spawnDetails(name, args) {
  const [command, second, third] = args;
  const argumentList = Array.isArray(second) ? second : [];
  const options = (Array.isArray(second) ? third : second) || {};
  const words = [command, ...argumentList].filter(word => typeof word === 'string');
  return {
    cwd: path.resolve(typeof options.cwd === 'string' ? options.cwd : process.cwd()),
    paths: name.startsWith('exec') && !name.startsWith('execFile') ? [] : words.filter(word => ABSOLUTE_ARGUMENT.test(word)).map(word => path.resolve(word)),
  };
}

function wrapChildProcess() {
  for (const name of SPAWN_METHODS) {
    const original = childProcess[name];
    if (typeof original !== 'function') continue;
    const wrapper = function tracedSpawn(...args) {
      const details = spawnDetails(name, args);
      const result = original.apply(this, args);
      const child = result && typeof result.pid === 'number' && !name.endsWith('Sync') ? result.pid : null;
      writeRecord({ op: name, kind: 'spawn', ...details, child });
      return result;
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
}
