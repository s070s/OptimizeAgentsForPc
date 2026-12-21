// Tests for core/scripts/tasks.mjs (single-project task tracking in .agents/project/). Run:
// node --test "tests/core/tasks.test.mjs"
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import os from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { migrateTask } from "../../core/scripts/tasks.mjs";
import { SCRATCH_BASE } from "../support/rendered-clients.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TOOL = path.join(REPO, "core", "scripts", "tasks.mjs");
const TEMPLATE_JSONC = path.join(REPO, "core", "project", "task-template.jsonc");
const TEMP_BASE = SCRATCH_BASE;
const COMMAND_TIMEOUT_MS = 60000;
const IGNORE_PATTERN = ".agents/project/";

function withTempDir(body) {
  fs.mkdirSync(TEMP_BASE, { recursive: true });
  const dir = fs.mkdtempSync(path.join(TEMP_BASE, "test-"));
  try {
    body(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function run(cwd, ...args) {
  const result = spawnSync(process.execPath, [TOOL, ...args], {
    cwd,
    encoding: "utf8",
    timeout: COMMAND_TIMEOUT_MS,
    env: { ...process.env, TZ: "UTC" },
  });
  return { code: result.status, out: result.stdout + result.stderr };
}

function git(cwd, ...args) {
  const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
    cwd,
    encoding: "utf8",
    timeout: COMMAND_TIMEOUT_MS,
  });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function isIgnored(cwd) {
  const result = spawnSync("git", ["check-ignore", "-q", ".agents/project/config.json"], { cwd, timeout: COMMAND_TIMEOUT_MS });
  return result.status === 0;
}

function makeGitRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  return dir;
}

function projectFile(root, ...parts) {
  return path.join(root, ".agents", "project", ...parts);
}

function readJsonFile(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function writeJsonFile(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2) + "\n");
}

// A project with the same defaults as the handoffs test project, set up through init.
function makeProject(root) {
  fs.mkdirSync(root, { recursive: true });
  const initialised = run(root, "init", "--root", root, "--title", "Demo project", "--prefix", "DM");
  assert.equal(initialised.code, 0, initialised.out);
  const configPath = projectFile(root, "config.json");
  const config = readJsonFile(configPath);
  Object.assign(config, {
    project_id: "Demo",
    stack: [{ name: "node", version: "24.11.0" }],
    runtime_versions: { node: "24.11.0" },
    background: "A demo.",
    technical: ["Keep it small."],
    validation_commands: [{ command: "npm test", purpose: "tests", required: true }],
  });
  writeJsonFile(configPath, config);
  return root;
}

// The commented template as JSON (it holds only whole-line // comments).
function readTemplate() {
  const strictText = fs.readFileSync(TEMPLATE_JSONC, "utf8").split(/\r?\n/).filter((line) => !/^\s*\/\//.test(line)).join("\n");
  return JSON.parse(strictText);
}

function writeRows(dir, rows) {
  const rowsPath = path.join(dir, "rows.json");
  fs.writeFileSync(rowsPath, JSON.stringify(rows));
  return rowsPath;
}

function snapshot(dir) {
  const files = {};
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const filePath = path.join(entry.parentPath, entry.name);
    files[path.relative(dir, filePath)] = fs.readFileSync(filePath, "latin1");
  }
  return files;
}

// The 2.0 shape of a 2.1 task: the .NET-only field names of the handoffs repo, in the same places.
function downgradeTo20(task, sdkVersion) {
  const context = {};
  for (const [key, value] of Object.entries(task.context)) {
    if (key === "stack") context.target_frameworks = value.map((item) => item.name);
    else if (key === "runtime_versions") context.sdk_version = sdkVersion;
    else context[key] = value;
  }
  return { ...task, schema_version: "2.0", context };
}

const SAMPLE_ROWS = [
  { id: "DM-001", title: "Done thing", objective: "Did it.", status: "done", done_date: "2026-11-01", done_commit: "abc1234" },
  {
    id: "DM-002",
    title: "Owner check",
    objective: "Owner checks the phone.",
    status: "blocked_owner",
    owner_required: true,
    human: { reason: "physical device access", action_required: "Test on phone", resume_condition: "Owner reports result" },
  },
  { id: "DM-003", title: "Next thing", objective: "Do the next thing.", done_when: "Tests pass.", verify: "unit_test" },
  { id: "DM-004", title: "Later thing", objective: "Do later.", depends_on: ["DM-003"] },
];

// A handoffs project folder (schema 2.0) built from imported tasks. The minimal variant has no SPEC.md, docs or archive.
function makeHandoffsFolder(dir, name = "Demo", { minimal = false } = {}) {
  const scratch = makeProject(path.join(dir, `scratch-${name}`));
  assert.equal(run(scratch, "import", "--root", scratch, writeRows(dir, SAMPLE_ROWS)).code, 0);
  const folder = path.join(dir, "handoffs-original", name);
  writeJsonFile(path.join(folder, "project.json"), {
    project_id: "Demo",
    prefix: "DM",
    title: "Demo project",
    repository_root: "C:\\demo",
    target_projects: ["."],
    target_frameworks: ["net10.0"],
    sdk_version: "10.0.403",
    background: "A demo.",
    technical: ["Keep it small."],
    validation_commands: [{ command: "dotnet test", purpose: "tests", required: true }],
  });
  for (const row of SAMPLE_ROWS) {
    const task = readJsonFile(projectFile(scratch, "tasks", `${row.id}.json`));
    // The handoffs repo keeps done tasks in tasks/done/.
    const taskFolder = task.tracking.status === "done" ? path.join(folder, "tasks", "done") : path.join(folder, "tasks");
    writeJsonFile(path.join(taskFolder, `${row.id}.json`), downgradeTo20(task, "10.0.403"));
  }
  fs.writeFileSync(path.join(folder, "HANDOFF.md"), "# Handoff\n");
  fs.writeFileSync(path.join(folder, "TASKS.md"), "generated, not copied\n");
  if (minimal) return folder;
  fs.writeFileSync(path.join(folder, "SPEC.md"), "# Spec\n");
  fs.mkdirSync(path.join(folder, "docs"));
  fs.writeFileSync(path.join(folder, "docs", "plan.md"), "# Plan\n");
  fs.mkdirSync(path.join(folder, "archive"));
  fs.writeFileSync(path.join(folder, "archive", "old-tasks.md"), "# Old\n");
  return folder;
}

// ---------- ported from handoffs/tools/tasks.test.mjs ----------

test("import, build and check pass on a valid project", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    const imported = run(root, "import", "--root", root, writeRows(dir, SAMPLE_ROWS));
    assert.equal(imported.code, 0, imported.out);
    const checked = run(root, "check", "--root", root);
    assert.equal(checked.code, 0, checked.out);
    const markdown = fs.readFileSync(projectFile(root, "TASKS.md"), "utf8");
    assert.equal((markdown.match(/▶ RESUME HERE/g) ?? []).length, 1);
    assert.ok(markdown.indexOf("▶ RESUME HERE") < markdown.indexOf("**DM-003**"));
    assert.ok(markdown.indexOf("**DM-002**") < markdown.indexOf("▶ RESUME HERE"));
    assert.match(markdown, /Do not edit by hand/);
    const task = readJsonFile(projectFile(root, "tasks", "DM-003.json"));
    assert.equal(task.schema_version, "2.3");
    assert.equal(task.validation.commands[0].command, "npm test");
    assert.equal(task.acceptance_criteria[0].verification_method, "unit_test");
    assert.deepEqual(task.context.stack, [{ name: "node", version: "24.11.0" }]);
    assert.deepEqual(task.context.runtime_versions, { node: "24.11.0" });
    assert.equal(task.tracking.project_id, "Demo");
    assert.match(task.tracking.timestamps.created_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    const done = readJsonFile(projectFile(root, "tasks", "DM-001.json"));
    assert.equal(done.tracking.done_commit, done.tracking.git.completion_commit);
    assert.equal(done.tracking.done_date, "2026-11-01");
    const index = readJsonFile(projectFile(root, "tasks", "index.json"));
    assert.match(index.generated_note, /Do not edit by hand/);
  });
});

test("set moves the resume point and keeps done fields in sync", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    run(root, "import", "--root", root, writeRows(dir, SAMPLE_ROWS));
    const doing = run(root, "set", "--root", root, "DM-003", "doing", "--base", "1111111");
    assert.equal(doing.code, 0, doing.out);
    const doneRun = run(root, "set", "--root", root, "DM-003", "done", "--commit", "2222222", "--result", 'AC-001=pass:"unit tests pass"');
    assert.equal(doneRun.code, 0, doneRun.out);
    const task = readJsonFile(projectFile(root, "tasks", "DM-003.json"));
    assert.equal(task.tracking.execution_history.attempt_count, 1);
    assert.equal(task.tracking.git.base_commit, "1111111");
    assert.equal(task.tracking.git.completion_commit, "2222222");
    assert.equal(task.tracking.done_commit, "2222222");
    assert.match(task.tracking.timestamps.completed_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    const index = readJsonFile(projectFile(root, "tasks", "index.json"));
    assert.equal(index.resume_task_id, "DM-004");
    assert.equal(run(root, "check", "--root", root).code, 0);
  });
});

test("set doing is refused once the template's retry_policy.max_attempts attempts are used, and --retry allows one more; a doing re-run is no attempt (LT1)", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    run(root, "import", "--root", root, writeRows(dir, SAMPLE_ROWS));
    const taskPath = projectFile(root, "tasks", "DM-001.json");
    const maxAttempts = readTemplate().execution.failure_handling.retry_policy.max_attempts;
    assert.equal("execution" in readJsonFile(taskPath), false, "a task file holds no execution block");
    for (let repeat = 1; repeat <= maxAttempts + 1; repeat += 1) {
      assert.equal(run(root, "set", "--root", root, "DM-001", "doing").code, 0, `doing repeat ${repeat}`);
    }
    assert.equal(readJsonFile(taskPath).tracking.execution_history.attempt_count, 1, "doing, doing, ... is one attempt");
    for (let attempt = 2; attempt <= maxAttempts; attempt += 1) {
      assert.equal(run(root, "set", "--root", root, "DM-001", "blocked", "--error", "failed").code, 0);
      assert.equal(run(root, "set", "--root", root, "DM-001", "doing").code, 0, `attempt ${attempt}`);
    }
    assert.equal(run(root, "set", "--root", root, "DM-001", "blocked", "--error", "failed").code, 0);
    const refused = run(root, "set", "--root", root, "DM-001", "doing");
    assert.equal(refused.code, 1, refused.out);
    assert.match(refused.out, new RegExp(`${maxAttempts} attempts used, max_attempts is ${maxAttempts}`));
    assert.match(refused.out, /blocked_owner|blocked/);
    assert.equal(readJsonFile(taskPath).tracking.execution_history.attempt_count, maxAttempts);
    const forceOnly = run(root, "set", "--root", root, "DM-001", "doing", "--force");
    assert.equal(forceOnly.code, 1, "--force does not skip the attempt limit");
    const forced = run(root, "set", "--root", root, "DM-001", "doing", "--retry");
    assert.equal(forced.code, 0, forced.out);
    assert.equal(readJsonFile(taskPath).tracking.execution_history.attempt_count, maxAttempts + 1);
  });
});

test("set back to todo clears the completion data", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    run(root, "import", "--root", root, writeRows(dir, SAMPLE_ROWS));
    assert.equal(run(root, "set", "--root", root, "DM-001", "todo", "--note", "redo it").code, 0);
    const task = readJsonFile(projectFile(root, "tasks", "DM-001.json"));
    assert.equal(task.tracking.done_date, null);
    assert.equal(task.tracking.done_commit, null);
    assert.equal(task.tracking.timestamps.completed_at, null);
    assert.equal(task.tracking.execution_history.resume_note, "redo it");
    assert.equal(readJsonFile(projectFile(root, "tasks", "index.json")).resume_task_id, "DM-001");
    assert.equal(run(root, "check", "--root", root).code, 0);
  });
});

test("resume waits on the owner when only owner tasks are left", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    run(root, "import", "--root", root, writeRows(dir, SAMPLE_ROWS.slice(0, 2)));
    const index = readJsonFile(projectFile(root, "tasks", "index.json"));
    assert.equal(index.resume_task_id, "DM-002");
    assert.equal(index.resume_label, "waiting on owner");
  });
});

test("check catches broken tasks", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    run(root, "import", "--root", root, writeRows(dir, SAMPLE_ROWS));
    const filePath = projectFile(root, "tasks", "DM-004.json");
    const task = readJsonFile(filePath);
    task.tracking.depends_on = ["DM-999"];
    delete task.context.background;
    task.task.title = "{{short_actionable_title}}";
    writeJsonFile(filePath, task);
    const checked = run(root, "check", "--root", root);
    assert.equal(checked.code, 1);
    assert.match(checked.out, /depends_on unknown task DM-999/);
    assert.match(checked.out, /keys differ from the template/);
    assert.match(checked.out, /unfilled/);
  });
});

test("import rejects unsafe ids without writing any file", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    const rows = [
      { id: "DM-001", title: "Fine", objective: "x" },
      { id: "DM:002", title: "Bad id", objective: "y" },
    ];
    const imported = run(root, "import", "--root", root, writeRows(dir, rows));
    assert.equal(imported.code, 1);
    assert.equal(fs.existsSync(projectFile(root, "tasks", "DM-001.json")), false);
  });
});

test("check rejects owner tasks without human details", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    const rows = [{ id: "DM-001", title: "Owner", objective: "x" }];
    assert.equal(run(root, "import", "--root", root, writeRows(dir, rows)).code, 0);
    const filePath = projectFile(root, "tasks", "DM-001.json");
    const task = readJsonFile(filePath);
    task.tracking.status = "blocked_owner";
    task.tracking.owner_required = true;
    writeJsonFile(filePath, task);
    const checked = run(root, "check", "--root", root);
    assert.equal(checked.code, 1);
    assert.match(checked.out, /owner task needs human_intervention/);
  });
});

test("import refuses to overwrite without --force and writes nothing then", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    const rowsPath = writeRows(dir, SAMPLE_ROWS);
    assert.equal(run(root, "import", "--root", root, rowsPath).code, 0);
    fs.rmSync(projectFile(root, "tasks", "DM-004.json"));
    assert.equal(run(root, "import", "--root", root, rowsPath).code, 1);
    assert.equal(fs.existsSync(projectFile(root, "tasks", "DM-004.json")), false);
    assert.equal(run(root, "import", "--root", root, rowsPath, "--force").code, 0);
    assert.equal(fs.existsSync(projectFile(root, "tasks", "DM-004.json")), true);
  });
});

// ---------- init ----------

test("init creates the folder, is idempotent and never overwrites", () => {
  withTempDir((dir) => {
    const root = path.join(dir, "MyApp");
    fs.mkdirSync(root);
    const first = run(root, "init", "--root", root);
    assert.equal(first.code, 0, first.out);
    const config = readJsonFile(projectFile(root, "config.json"));
    assert.equal(config.schema, "2.1");
    assert.equal(config.project_id, "MyApp");
    assert.equal(config.prefix, "MA");
    assert.equal(config.git, "tracked");
    assert.deepEqual(config.stack, []);
    assert.ok(fs.existsSync(projectFile(root, "memory", "MEMORY.md")));
    assert.ok(fs.statSync(projectFile(root, "tasks")).isDirectory());
    assert.equal(run(root, "check", "--root", root).code, 0);
    const before = snapshot(root);
    const second = run(root, "init", "--root", root);
    assert.equal(second.code, 0, second.out);
    assert.match(second.out, /nothing changed/);
    assert.deepEqual(snapshot(root), before);
    // An edited config survives another init, even one with other options.
    config.title = "Edited by hand";
    writeJsonFile(projectFile(root, "config.json"), config);
    assert.equal(run(root, "init", "--root", root, "--title", "Other").code, 0);
    assert.equal(readJsonFile(projectFile(root, "config.json")).title, "Edited by hand");
    const conflicting = run(root, "init", "--root", root, "--git", "ignored");
    assert.equal(conflicting.code, 1);
    assert.match(conflicting.out, /use git-mode ignored/);
  });
});

test("init rejects bad options and local mode outside git", () => {
  withTempDir((dir) => {
    const badPrefix = run(dir, "init", "--root", dir, "--prefix", "a-b");
    assert.equal(badPrefix.code, 1);
    const badMode = run(dir, "init", "--root", dir, "--git", "secret");
    assert.equal(badMode.code, 1);
    const outsideGit = run(dir, "init", "--root", dir, "--git", "local");
    assert.equal(outsideGit.code, 1);
    assert.match(outsideGit.out, /local needs a git repository/);
    assert.equal(outsideGit.out.trim().split("\n").length, 1);
    assert.equal(fs.existsSync(projectFile(dir, "config.json")), false);
  });
});

// ---------- git modes ----------

test("git modes ignored, local and tracked switch cleanly in a git repo", () => {
  withTempDir((dir) => {
    const root = makeGitRepo(path.join(dir, "repo"));
    const gitignore = path.join(root, ".gitignore");
    const exclude = path.join(root, ".git", "info", "exclude");
    // CRLF on purpose: the marked line must use the file's own line ending and leave every other byte alone.
    const originalGitignore = "node_modules/\r\n*.log\r\n";
    fs.writeFileSync(gitignore, originalGitignore);
    const originalExclude = fs.readFileSync(exclude, "utf8");

    const initialised = run(root, "init", "--root", root, "--git", "ignored");
    assert.equal(initialised.code, 0, initialised.out);
    const ignoredText = fs.readFileSync(gitignore, "utf8");
    assert.ok(ignoredText.startsWith(originalGitignore));
    assert.ok(ignoredText.endsWith(`\r\n${IGNORE_PATTERN}\r\n`));
    assert.ok(isIgnored(root));
    assert.equal(run(root, "check", "--root", root).code, 0);

    const local = run(root, "git-mode", "--root", root, "local");
    assert.equal(local.code, 0, local.out);
    assert.equal(fs.readFileSync(gitignore, "utf8"), originalGitignore);
    assert.ok(fs.readFileSync(exclude, "utf8").endsWith(`${IGNORE_PATTERN}\n`));
    assert.equal(readJsonFile(projectFile(root, "config.json")).git, "local");
    assert.ok(isIgnored(root));
    assert.equal(run(root, "check", "--root", root).code, 0);
    const excludeAfterLocal = fs.readFileSync(exclude, "utf8");
    assert.equal(run(root, "git-mode", "--root", root, "local").code, 0);
    assert.equal(fs.readFileSync(exclude, "utf8"), excludeAfterLocal);

    const tracked = run(root, "git-mode", "--root", root, "tracked");
    assert.equal(tracked.code, 0, tracked.out);
    assert.equal(fs.readFileSync(gitignore, "utf8"), originalGitignore);
    assert.equal(fs.readFileSync(exclude, "utf8"), originalExclude);
    assert.equal(isIgnored(root), false);
    assert.equal(readJsonFile(projectFile(root, "config.json")).git, "tracked");
    assert.equal(run(root, "check", "--root", root).code, 0);
  });
});

test("check reports a git mode that is not applied", () => {
  withTempDir((dir) => {
    const root = makeGitRepo(path.join(dir, "repo"));
    assert.equal(run(root, "init", "--root", root, "--git", "local").code, 0);
    const exclude = path.join(root, ".git", "info", "exclude");
    fs.writeFileSync(exclude, fs.readFileSync(exclude, "utf8").replace(`${IGNORE_PATTERN}\n`, ""));
    const checked = run(root, "check", "--root", root);
    assert.equal(checked.code, 1);
    assert.match(checked.out, /git mode local/);
    assert.equal(run(root, "git-mode", "--root", root, "local").code, 0);
    assert.equal(run(root, "check", "--root", root).code, 0);
  });
});

test("git modes work in a linked worktree and find the root from the current folder", () => {
  withTempDir((dir) => {
    const main = makeGitRepo(path.join(dir, "main"));
    git(main, "commit", "-q", "--allow-empty", "-m", "first");
    const worktree = path.join(dir, "linked");
    git(main, "worktree", "add", "-q", worktree, "-b", "side");
    const subfolder = path.join(worktree, "src");
    fs.mkdirSync(subfolder);
    const sharedExclude = path.join(main, ".git", "info", "exclude");

    const initialised = run(subfolder, "init", "--git", "local");
    assert.equal(initialised.code, 0, initialised.out);
    assert.ok(fs.existsSync(projectFile(worktree, "config.json")));
    assert.ok(fs.readFileSync(sharedExclude, "utf8").includes(IGNORE_PATTERN));
    assert.ok(isIgnored(worktree));
    assert.equal(run(subfolder, "check").code, 0);

    const ignored = run(worktree, "git-mode", "ignored");
    assert.equal(ignored.code, 0, ignored.out);
    assert.equal(fs.readFileSync(sharedExclude, "utf8").includes(IGNORE_PATTERN), false);
    assert.ok(fs.readFileSync(path.join(worktree, ".gitignore"), "utf8").includes(IGNORE_PATTERN));
    assert.ok(isIgnored(worktree));
    assert.equal(run(worktree, "check").code, 0);
  });
});

test("a linked worktree without its own project folder reads the main worktree's tasks", () => {
  withTempDir((dir) => {
    const main = makeGitRepo(path.join(dir, "main"));
    git(main, "commit", "-q", "--allow-empty", "-m", "first");
    makeProject(main);
    assert.equal(run(main, "import", "--root", main, writeRows(dir, SAMPLE_ROWS)).code, 0);
    const worktree = path.join(dir, "linked");
    git(main, "worktree", "add", "-q", worktree, "-b", "side");
    const shown = run(worktree, "show", "DM-001");
    assert.equal(shown.code, 0, shown.out);
    assert.match(shown.out, /DM-001/);
    assert.equal(fs.existsSync(projectFile(worktree, "config.json")), false);
  });
});

// ---------- schema 2.0 -> 2.1 ----------

test("2.0 task files are read and written back as 2.3", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    run(root, "import", "--root", root, writeRows(dir, SAMPLE_ROWS));
    const filePath = projectFile(root, "tasks", "DM-003.json");
    const current = readJsonFile(filePath);
    writeJsonFile(filePath, downgradeTo20(current, "10.0.403"));
    assert.equal(run(root, "build", "--root", root).code, 0);
    const checked = run(root, "check", "--root", root);
    assert.equal(checked.code, 0, checked.out);

    assert.equal(run(root, "set", "--root", root, "DM-003", "doing").code, 0);
    const migrated = readJsonFile(filePath);
    assert.equal(migrated.schema_version, "2.3");
    assert.deepEqual(migrated.context.stack, [{ name: "node", version: null }]);
    assert.deepEqual(migrated.context.runtime_versions, { sdk: "10.0.403" });
    assert.deepEqual(Object.keys(migrated.context), Object.keys(current.context));
    assert.equal(run(root, "check", "--root", root).code, 0);
  });
});

test("migrateTask maps the 2.0, 2.1 and 2.2 fields to 2.3 and leaves 2.3 tasks alone", () => {
  const legacy = {
    schema_version: "2.0",
    task_id: "X-1",
    context: { repository_root: ".", target_projects: ["."], target_frameworks: ["net8.0"], sdk_version: null, background: "b" },
  };
  const migrated = migrateTask(legacy);
  assert.equal(migrated.schema_version, "2.3");
  assert.equal(migrated.tracking.parent_id, null);
  assert.deepEqual(Object.keys(migrated.context), ["repository_root", "target_projects", "stack", "runtime_versions", "background"]);
  assert.deepEqual(migrated.context.stack, [{ name: "net8.0", version: null }]);
  assert.deepEqual(migrated.context.runtime_versions, {});
  assert.equal(legacy.schema_version, "2.0");
  const current = { schema_version: "2.3", context: { stack: [] } };
  assert.equal(migrateTask(current), current);

  // 2.1: a parent_id and a result per criterion; a task that was done gets "not_recorded", never an invented pass.
  const previous = {
    schema_version: "2.1",
    tracking: { status: "done" },
    acceptance_criteria: [{ id: "AC-001", description: "d" }],
  };
  const upgraded = migrateTask(previous);
  assert.equal(upgraded.schema_version, "2.3");
  assert.deepEqual(upgraded.acceptance_criteria[0].result, { status: "not_recorded", evidence: null });
  assert.equal(migrateTask({ ...previous, tracking: { status: "todo" } }).acceptance_criteria[0].result, null);
  assert.equal(previous.schema_version, "2.1");
});

test("import maps 2.0 row fields to stack and runtime_versions", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    const rows = [{ id: "DM-001", title: "Old row", objective: "x", target_frameworks: ["net9.0"], sdk_version: "9.0.100" }];
    assert.equal(run(root, "import", "--root", root, writeRows(dir, rows)).code, 0);
    const task = readJsonFile(projectFile(root, "tasks", "DM-001.json"));
    assert.deepEqual(task.context.stack, [{ name: "net9.0", version: null }]);
    assert.deepEqual(task.context.runtime_versions, { sdk: "9.0.100" });
    assert.equal("target_frameworks" in task.context, false);
    assert.equal(run(root, "check", "--root", root).code, 0);
  });
});

test("import keeps requirement IDs from REQUIREMENTS.md and check rejects duplicates", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    const rows = [
      {
        id: "DM-001",
        title: "Keep IDs",
        objective: "x",
        fr: [{ id: "FR-007", description: "Shows the list." }, "Sorts the list."],
        br: [{ id: "BR-003", description: "Prices are never negative." }],
        ac: [{ description: "List shown and sorted (EC-002).", verification_method: "unit_test", requirement_ids: ["FR-007", "BR-003"] }],
      },
    ];
    assert.equal(run(root, "import", "--root", root, writeRows(dir, rows)).code, 0);
    const filePath = projectFile(root, "tasks", "DM-001.json");
    const task = readJsonFile(filePath);
    assert.deepEqual(task.requirements.functional.map((item) => item.id), ["FR-007", "FR-L002"]);
    assert.deepEqual(task.acceptance_criteria[0].requirement_ids, ["FR-007", "BR-003"]);
    const checked = run(root, "check", "--root", root);
    assert.equal(checked.code, 0, checked.out);
    task.requirements.functional[1].id = "FR-007";
    writeJsonFile(filePath, task);
    const broken = run(root, "check", "--root", root);
    assert.equal(broken.code, 1);
    assert.match(broken.out, /requirement ids must be unique/);
  });
});

const COVERAGE_REQUIREMENTS = [
  "# Requirements",
  "| ID | Requirement | Source | Verification |",
  "|---|---|---|---|",
  "| FR-001 | Shows the list. | owner | unit_test |",
  "| **FR-002** | Sorts the list (never dropped: kept stable). | owner | unit_test |",
  "| FR-003 | Exports the list. | owner | dropped: not needed |",
  "| ID | Category | Requirement | Target | Verification |",
  "| NFR-001 | performance | Renders fast. | <= 200 ms | benchmark |",
  "| ID | Case | Expected behaviour | Guards | Verification |",
  "| EC-001 | Empty list | Shows a hint | FR-001 | unit_test |",
  "",
].join("\n");

test("coverage passes when every live requirement is named by a task, and lists the gaps otherwise", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    const missing = run(root, "coverage", "--root", root);
    assert.equal(missing.code, 1);
    assert.match(missing.out, /REQUIREMENTS\.md not found/);

    fs.writeFileSync(projectFile(root, "REQUIREMENTS.md"), COVERAGE_REQUIREMENTS);
    const rows = [
      {
        id: "DM-001",
        title: "Show the list",
        objective: "x",
        fr: [{ id: "FR-001", description: "Shows the list." }],
        ac: [{ description: "An empty list shows a hint (EC-001).", verification_method: "unit_test", requirement_ids: ["FR-001"] }],
      },
    ];
    assert.equal(run(root, "import", "--root", root, writeRows(dir, rows)).code, 0);
    const gaps = run(root, "coverage", "--root", root);
    assert.equal(gaps.code, 1);
    assert.match(gaps.out, /FR-002: no task covers it/);
    assert.match(gaps.out, /NFR-001: no task covers it/);
    assert.doesNotMatch(gaps.out, /\bFR-003\b|\bEC-001\b|\bFR-001:/);

    const more = [
      {
        id: "DM-002",
        title: "Sort fast",
        objective: "x",
        fr: [{ id: "FR-002", description: "Sorts the list." }],
        nfr: [{ id: "NFR-001", category: "performance", description: "Renders fast.", target: "<= 200 ms", verification_method: "benchmark" }],
        ac: [{ description: "Sorted within 200 ms.", verification_method: "benchmark", requirement_ids: ["FR-002", "NFR-001"] }],
      },
    ];
    const morePath = path.join(dir, "more.json");
    fs.writeFileSync(morePath, JSON.stringify(more));
    assert.equal(run(root, "import", "--root", root, morePath).code, 0);
    const covered = run(root, "coverage", "--root", root);
    assert.equal(covered.code, 0, covered.out);
    assert.match(covered.out, /ok: 4 requirement\(s\) covered by 2 task\(s\)/);

    const taskPath = projectFile(root, "tasks", "DM-002.json");
    const task = readJsonFile(taskPath);
    task.acceptance_criteria[0].requirement_ids.push("FR-003");
    writeJsonFile(taskPath, task);
    const unknown = run(root, "coverage", "--root", root);
    assert.equal(unknown.code, 1);
    assert.match(unknown.out, /DM-002\.json: names FR-003, which REQUIREMENTS\.md does not list \(or lists as dropped\)/);
  });
});

test("coverage does not count task-local IDs of plain-text requirements or dropped tasks", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    fs.writeFileSync(projectFile(root, "REQUIREMENTS.md"), COVERAGE_REQUIREMENTS);
    const rows = [
      { id: "DM-001", title: "Tooling", objective: "Set up the tools." },
      { id: "DM-002", title: "Plain text", objective: "x", fr: ["Shows the list.", "Sorts the list."] },
      {
        id: "DM-003",
        title: "Dropped",
        objective: "x",
        fr: [{ id: "FR-001", description: "Shows the list." }, { id: "FR-002", description: "Sorts the list." }],
        nfr: [{ id: "NFR-001", category: "performance", description: "Renders fast.", target: "<= 200 ms", verification_method: "benchmark" }],
        ac: [{ description: "An empty list shows a hint (EC-001).", verification_method: "unit_test", requirement_ids: ["FR-001"] }],
      },
    ];
    assert.equal(run(root, "import", "--root", root, writeRows(dir, rows)).code, 0);
    assert.deepEqual(readJsonFile(projectFile(root, "tasks", "DM-001.json")).requirements.functional.map((item) => item.id), ["FR-L001"]);
    const beforeDrop = run(root, "coverage", "--root", root);
    assert.equal(beforeDrop.code, 0, beforeDrop.out);
    assert.equal(run(root, "drop", "--root", root, "DM-003", "--reason", "replaced by DM-004").code, 0);
    const afterDrop = run(root, "coverage", "--root", root);
    assert.equal(afterDrop.code, 1);
    for (const id of ["FR-001", "FR-002", "NFR-001"]) assert.match(afterDrop.out, new RegExp(`${id}: no task covers it`));
  });
});

// ---------- adopt ----------

function assertAdopts(dir, originalFolder, label) {
  // Work on a copy: the original handoffs folder is never touched.
  const source = path.join(dir, `${label}-source`);
  fs.cpSync(originalFolder, source, { recursive: true });
  const sourceBefore = snapshot(source);
  const project = readJsonFile(path.join(source, "project.json"));
  const root = makeGitRepo(path.join(dir, `${label}-repo`));

  const adopted = run(root, "adopt", "--root", root, source);
  assert.equal(adopted.code, 0, adopted.out);
  const checked = run(root, "check", "--root", root);
  assert.equal(checked.code, 0, checked.out);
  const config = readJsonFile(projectFile(root, "config.json"));
  assert.equal(config.schema, "2.1");
  assert.equal(config.project_id, project.project_id);
  assert.deepEqual(config.stack.map((item) => item.name), project.target_frameworks ?? []);
  assert.deepEqual(config.validation_commands, project.validation_commands ?? []);

  const doneNames = fs.readdirSync(path.join(source, "tasks", "done"));
  assert.ok(doneNames.length > 0, "the handoffs fixture has a done task in tasks/done");
  const openNames = fs.readdirSync(path.join(source, "tasks")).filter((name) => name.endsWith(".json") && name !== "index.json");
  const sourceTasks = [...openNames, ...doneNames];
  assert.equal(fs.readdirSync(projectFile(root, "tasks")).filter((name) => name.endsWith(".json") && name !== "index.json").length, sourceTasks.length);
  for (const name of sourceTasks) {
    const task = readJsonFile(projectFile(root, "tasks", name));
    assert.equal(task.schema_version, "2.3", name);
    assert.equal("target_frameworks" in task.context, false, name);
  }
  for (const name of ["project.json", "HANDOFF.md", "SPEC.md", "docs", "archive"]) {
    const archived = projectFile(root, "archive", "handoffs", path.basename(source), name);
    assert.equal(fs.existsSync(archived), fs.existsSync(path.join(source, name)), name);
  }
  assert.equal(fs.existsSync(projectFile(root, "archive", "handoffs", path.basename(source), "TASKS.md")), false);
  assert.deepEqual(snapshot(source), sourceBefore);

  const again = run(root, "adopt", "--root", root, source);
  assert.equal(again.code, 1);
  assert.match(again.out, /exists \(use --force/);
  assert.equal(run(root, "adopt", "--root", root, source, "--force").code, 0);
  assert.equal(run(root, "check", "--root", root).code, 0);
}

test("adopt brings a copy of a handoffs project folder in and builds it", () => {
  withTempDir((dir) => {
    assertAdopts(dir, makeHandoffsFolder(dir), "full");
    // Without SPEC.md, docs and archive the optional items are skipped, not required.
    assertAdopts(dir, makeHandoffsFolder(dir, "Minimal", { minimal: true }), "minimal");
  });
});

test("adopt maps sdk_version and keeps an existing config", () => {
  withTempDir((dir) => {
    const folder = makeHandoffsFolder(dir);
    const fresh = makeGitRepo(path.join(dir, "fresh"));
    assert.equal(run(fresh, "adopt", "--root", fresh, folder, "--git", "ignored").code, 0);
    const config = readJsonFile(projectFile(fresh, "config.json"));
    assert.deepEqual(config.runtime_versions, { sdk: "10.0.403" });
    assert.equal(config.git, "ignored");
    assert.ok(isIgnored(fresh));

    const existing = makeProject(path.join(dir, "existing"));
    const adopted = run(existing, "adopt", "--root", existing, folder);
    assert.equal(adopted.code, 0, adopted.out);
    assert.match(adopted.out, /kept the existing config.json/);
    assert.equal(readJsonFile(projectFile(existing, "config.json")).title, "Demo project");
    assert.equal(run(existing, "check", "--root", existing).code, 0);
  });
});

// ---------- review fixes ----------

test("import with a bad later row writes no file", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    const good = { id: "DM-001", title: "Fine", objective: "x" };
    const badRows = [
      { id: "DM-002", title: "Null requirement", objective: "y", nfr: [null] },
      { id: "DM-002", title: "Bad status", objective: "y", status: "finished" },
      { id: "DM-002", title: "Bad order", objective: "y", order: "first" },
      { id: "DM-002", title: "Null file", objective: "y", files: [null] },
      { id: "DM-002", title: "Unknown dependency", objective: "y", depends_on: ["DM-404"] },
    ];
    for (const bad of badRows) {
      const imported = run(root, "import", "--root", root, writeRows(dir, [good, bad]));
      assert.equal(imported.code, 1, bad.title);
      assert.deepEqual(fs.readdirSync(projectFile(root, "tasks")), ["index.json"], bad.title);
    }
  });
});

test("init in a linked worktree keeps the main repo's local mode", () => {
  withTempDir((dir) => {
    const main = makeGitRepo(path.join(dir, "main"));
    git(main, "commit", "-q", "--allow-empty", "-m", "first");
    assert.equal(run(main, "init", "--root", main, "--git", "local").code, 0);
    const sharedExclude = path.join(main, ".git", "info", "exclude");
    const worktree = path.join(dir, "linked");
    git(main, "worktree", "add", "-q", worktree, "-b", "side");

    const initialised = run(worktree, "init", "--root", worktree);
    assert.equal(initialised.code, 0, initialised.out);
    assert.equal(readJsonFile(projectFile(worktree, "config.json")).git, "local");
    assert.ok(fs.readFileSync(sharedExclude, "utf8").includes(IGNORE_PATTERN));
    assert.ok(isIgnored(main));
    assert.equal(run(main, "check", "--root", main).code, 0);
    assert.equal(run(worktree, "check", "--root", worktree).code, 0);

    // Switching this worktree away from local is the only thing that removes the shared line, and it says so.
    const switched = run(worktree, "git-mode", "--root", worktree, "tracked");
    assert.equal(switched.code, 0, switched.out);
    assert.match(switched.out, /other worktrees/);
    assert.equal(fs.readFileSync(sharedExclude, "utf8").includes(IGNORE_PATTERN), false);
  });
});

test("init --git tracked is refused while the shared exclude hides the project", () => {
  withTempDir((dir) => {
    const main = makeGitRepo(path.join(dir, "main"));
    git(main, "commit", "-q", "--allow-empty", "-m", "first");
    assert.equal(run(main, "init", "--root", main, "--git", "local").code, 0);
    const worktree = path.join(dir, "linked");
    git(main, "worktree", "add", "-q", worktree, "-b", "side");

    const refused = run(worktree, "init", "--root", worktree, "--git", "tracked");
    assert.notEqual(refused.code, 0);
    assert.match(refused.out, /use --git local/);
    assert.equal(fs.existsSync(projectFile(worktree, "config.json")), false);
    assert.ok(fs.readFileSync(path.join(main, ".git", "info", "exclude"), "utf8").includes(IGNORE_PATTERN));
  });
});

test("git-mode tracked repairs a worktree whose config says tracked while the shared exclude hides it", () => {
  withTempDir((dir) => {
    const main = makeGitRepo(path.join(dir, "main"));
    git(main, "commit", "-q", "--allow-empty", "-m", "first");
    const worktree = path.join(dir, "linked");
    git(main, "worktree", "add", "-q", worktree, "-b", "side");
    assert.equal(run(worktree, "init", "--root", worktree, "--git", "tracked").code, 0);
    assert.equal(run(main, "init", "--root", main, "--git", "local").code, 0);
    const sharedExclude = path.join(main, ".git", "info", "exclude");
    assert.notEqual(run(worktree, "check", "--root", worktree).code, 0);

    // Re-running init keeps the config's own mode as the previous one and leaves the shared line alone.
    assert.equal(run(worktree, "init", "--root", worktree).code, 0);
    assert.ok(fs.readFileSync(sharedExclude, "utf8").includes(IGNORE_PATTERN));

    const repaired = run(worktree, "git-mode", "--root", worktree, "tracked");
    assert.equal(repaired.code, 0, repaired.out);
    assert.match(repaired.out, /other worktrees/);
    assert.equal(fs.readFileSync(sharedExclude, "utf8").includes(IGNORE_PATTERN), false);
    assert.equal(run(worktree, "check", "--root", worktree).code, 0);
  });
});

test("set blocked_owner needs the three human details and then passes check", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    run(root, "import", "--root", root, writeRows(dir, [{ id: "DM-001", title: "Owner step", objective: "x" }]));
    const filePath = projectFile(root, "tasks", "DM-001.json");

    const none = run(root, "set", "--root", root, "DM-001", "blocked_owner");
    assert.equal(none.code, 1);
    assert.match(none.out, /needs --reason, --action, --resume/);
    assert.equal(readJsonFile(filePath).tracking.status, "todo");
    const partial = run(root, "set", "--root", root, "DM-001", "blocked_owner", "--reason", "needs a phone");
    assert.equal(partial.code, 1);
    assert.match(partial.out, /needs --action, --resume/);

    const full = run(root, "set", "--root", root, "DM-001", "blocked_owner", "--reason", "needs a phone", "--action", "Test on the phone", "--resume", "Owner reports");
    assert.equal(full.code, 0, full.out);
    const tracking = readJsonFile(filePath).tracking;
    assert.equal(tracking.owner_required, true);
    assert.deepEqual(tracking.human_intervention, {
      required: true,
      reason: "needs a phone",
      action_required: "Test on the phone",
      resume_condition: "Owner reports",
    });
    assert.equal(run(root, "check", "--root", root).code, 0);
    // The details stay in the file, so setting the status again needs no options.
    assert.equal(run(root, "set", "--root", root, "DM-001", "blocked_owner").code, 0);
  });
});

test("adopt keeps one archive folder per adopted project", () => {
  withTempDir((dir) => {
    const first = makeHandoffsFolder(dir, "Demo");
    const second = makeHandoffsFolder(dir, "Other", { minimal: true });
    // The second project has its own task id, so both fit into one project.
    const secondTask = readJsonFile(path.join(second, "tasks", "DM-003.json"));
    fs.rmSync(path.join(second, "tasks"), { recursive: true });
    writeJsonFile(path.join(second, "tasks", "DM-010.json"), { ...secondTask, task_id: "DM-010" });
    const root = makeGitRepo(path.join(dir, "repo"));

    assert.equal(run(root, "adopt", "--root", root, first).code, 0);
    const adopted = run(root, "adopt", "--root", root, second);
    assert.equal(adopted.code, 0, adopted.out);
    assert.equal(run(root, "check", "--root", root).code, 0);
    for (const name of ["project.json", "HANDOFF.md"]) {
      assert.ok(fs.existsSync(projectFile(root, "archive", "handoffs", "Demo", name)), name);
      assert.ok(fs.existsSync(projectFile(root, "archive", "handoffs", "Other", name)), name);
    }
    assert.ok(fs.existsSync(projectFile(root, "archive", "handoffs", "Demo", "SPEC.md")));
    assert.equal(fs.existsSync(projectFile(root, "archive", "handoffs", "Other", "SPEC.md")), false);
  });
});

test("adopt rejects a duplicate task_id and sets the repository root", () => {
  withTempDir((dir) => {
    const folder = makeHandoffsFolder(dir);
    const root = makeGitRepo(path.join(dir, "repo"));
    const taskPath = path.join(folder, "tasks", "DM-003.json");
    const task = readJsonFile(taskPath);
    writeJsonFile(path.join(folder, "tasks", "DM-003-copy.json"), task);
    const duplicate = run(root, "adopt", "--root", root, folder);
    assert.equal(duplicate.code, 1);
    assert.match(duplicate.out, /duplicate task_id DM-003/);
    assert.equal(fs.existsSync(projectFile(root, "config.json")), false);

    fs.rmSync(path.join(folder, "tasks", "DM-003-copy.json"));

    // A stale open copy of a task that moved to tasks/done/ is a duplicate too, named by its folder.
    const doneCopy = path.join(folder, "tasks", "DM-001.json");
    fs.copyFileSync(path.join(folder, "tasks", "done", "DM-001.json"), doneCopy);
    const staleCopy = run(root, "adopt", "--root", root, folder);
    assert.equal(staleCopy.code, 1);
    assert.match(staleCopy.out, /done\/DM-001\.json: duplicate task_id DM-001/);
    assert.equal(fs.existsSync(projectFile(root, "config.json")), false);
    fs.rmSync(doneCopy);

    task.context.repository_root = "C:\\demo";
    writeJsonFile(taskPath, task);
    assert.equal(run(root, "adopt", "--root", root, folder).code, 0);
    assert.equal(readJsonFile(projectFile(root, "tasks", "DM-003.json")).context.repository_root, ".");
    assert.equal(run(root, "check", "--root", root).code, 0);
  });
});

test("git-mode restores a .gitignore without a final newline byte for byte", () => {
  withTempDir((dir) => {
    for (const original of ["node_modules/", "node_modules/\r\n*.log"]) {
      const root = makeGitRepo(path.join(dir, "repo-" + original.length));
      const gitignore = path.join(root, ".gitignore");
      fs.writeFileSync(gitignore, original);
      assert.equal(run(root, "init", "--root", root, "--git", "ignored").code, 0);
      assert.ok(isIgnored(root));
      assert.equal(run(root, "check", "--root", root).code, 0);
      assert.equal(run(root, "git-mode", "--root", root, "tracked").code, 0);
      assert.equal(fs.readFileSync(gitignore, "utf8"), original);
    }
  });
});

// ---------- build, template, usage ----------

test("build output is stable: same input, same bytes", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    run(root, "import", "--root", root, writeRows(dir, SAMPLE_ROWS));
    const markdownPath = projectFile(root, "TASKS.md");
    const indexPath = projectFile(root, "tasks", "index.json");
    const markdown = fs.readFileSync(markdownPath);
    const index = fs.readFileSync(indexPath);
    assert.equal(run(root, "build", "--root", root).code, 0);
    assert.deepEqual(fs.readFileSync(markdownPath), markdown);
    assert.deepEqual(fs.readFileSync(indexPath), index);
    fs.rmSync(markdownPath);
    fs.rmSync(indexPath);
    assert.equal(run(root, "build", "--root", root).code, 0);
    assert.deepEqual(fs.readFileSync(markdownPath), markdown);
    assert.deepEqual(fs.readFileSync(indexPath), index);
    assert.equal(markdown.includes(Buffer.from("\r\n")), false);
    // A hand edit makes check fail until the next build.
    fs.appendFileSync(markdownPath, "hand edit\n");
    const checked = run(root, "check", "--root", root);
    assert.equal(checked.code, 1);
    assert.match(checked.out, /out of date \(run build\)/);
  });
});

test("template writes the strict JSON form of the 2.3 template, fixed texts included", () => {
  withTempDir((dir) => {
    const written = run(dir, "template", "--root", dir);
    assert.equal(written.code, 0, written.out);
    const template = readJsonFile(projectFile(dir, "task-template.json"));
    assert.equal(template.schema_version, "2.3");
    assert.ok(template.execution.failure_handling.retry_policy.max_attempts >= 1);
    assert.ok(Array.isArray(template.implementation.rules));
    assert.doesNotMatch(JSON.stringify(template.output), /strict JSON|without additional Markdown/);
    assert.deepEqual(Object.keys(template.context), [
      "repository_root",
      "target_projects",
      "stack",
      "runtime_versions",
      "background",
      "relevant_files",
      "existing_components",
    ]);
    assert.deepEqual(template.context.runtime_versions, {});
    const jsoncText = fs.readFileSync(TEMPLATE_JSONC, "utf8");
    assert.equal(/NuGet/.test(jsoncText), false);
  });
});

test("usage errors exit 1 with a one-line reason", () => {
  withTempDir((dir) => {
    const cases = [
      ["bogus"],
      [],
      ["set", "--root", dir, "DM-001"],
      ["check", "--root", dir, "--colour", "never"],
      ["build", "--root"],
      ["check", "--root", dir],
    ];
    for (const args of cases) {
      const result = run(dir, ...args);
      assert.equal(result.code, 1, args.join(" "));
      assert.equal(result.out.trim().split("\n").length, 1, `${args.join(" ")}: ${result.out}`);
    }
    makeProject(dir);
    const badStatus = run(dir, "set", "--root", dir, "DM-001", "finished");
    assert.equal(badStatus.code, 1);
    assert.match(badStatus.out, /status must be one of todo, doing, blocked, blocked_owner, done/);
  });
});

test("check ignores CRLF line endings in the generated files but still catches a content change", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    run(root, "import", "--root", root, writeRows(dir, [{ id: "DM-001", title: "First", objective: "x" }]));
    for (const generated of [projectFile(root, "TASKS.md"), projectFile(root, "tasks", "index.json")]) {
      const text = fs.readFileSync(generated, "utf8");
      fs.writeFileSync(generated, text.replace(/\n/g, "\r\n"));
    }
    const crlf = run(root, "check", "--root", root);
    assert.equal(crlf.code, 0, crlf.out);

    fs.appendFileSync(projectFile(root, "TASKS.md"), "extra line\r\n");
    const changed = run(root, "check", "--root", root);
    assert.equal(changed.code, 1);
    assert.match(changed.out, /out of date/);
  });
});

test("set leaving blocked_owner clears owner_required", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    run(root, "import", "--root", root, writeRows(dir, [{ id: "DM-001", title: "Owner step", objective: "x" }]));
    const filePath = projectFile(root, "tasks", "DM-001.json");
    const blocked = run(root, "set", "--root", root, "DM-001", "blocked_owner", "--reason", "r", "--action", "a", "--resume", "c");
    assert.equal(blocked.code, 0, blocked.out);

    const back = run(root, "set", "--root", root, "DM-001", "todo");
    assert.equal(back.code, 0, back.out);
    const tracking = readJsonFile(filePath).tracking;
    assert.equal(tracking.owner_required, false);
    assert.equal(tracking.human_intervention.required, false);
    assert.equal(run(root, "check", "--root", root).code, 0);
  });
});

test("writes leave no temporary files behind", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    run(root, "import", "--root", root, writeRows(dir, [{ id: "DM-001", title: "First", objective: "x" }]));
    const result = run(root, "set", "--root", root, "DM-001", "doing");
    assert.equal(result.code, 0, result.out);
    const leftovers = Object.keys(snapshot(projectFile(root))).filter((name) => /\.tmp/.test(name));
    assert.deepEqual(leftovers, []);
  });
});

test("a failed rename removes its temporary file", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    run(root, "import", "--root", root, writeRows(dir, [{ id: "DM-001", title: "First", objective: "x" }]));
    // A directory in place of TASKS.md makes the rename onto it fail.
    const targetPath = projectFile(root, "TASKS.md");
    fs.rmSync(targetPath, { force: true });
    fs.mkdirSync(targetPath);
    const result = run(root, "set", "--root", root, "DM-001", "doing");
    assert.notEqual(result.code, 0, result.out);
    const leftovers = fs.readdirSync(projectFile(root)).filter((name) => /\.tmp$/.test(name));
    assert.deepEqual(leftovers, []);
  });
});

// ---------- schema 2.2: add, edit, drop, split, next, show, results, dependencies, requirements ----------

function readTask(root, id) {
  return readJsonFile(projectFile(root, "tasks", `${id}.json`));
}

function importSample(dir, root, rows = SAMPLE_ROWS) {
  const imported = run(root, "import", "--root", root, writeRows(dir, rows));
  assert.equal(imported.code, 0, imported.out);
}

// The 2.1 shape of a 2.2 task: no parent_id and no criterion results.
function downgradeTo21(task) {
  const tracking = { ...task.tracking };
  delete tracking.parent_id;
  const criteria = task.acceptance_criteria.map(({ result, ...criterion }) => criterion);
  return { ...task, schema_version: "2.1", tracking, acceptance_criteria: criteria };
}

test("2.1 task files are read as 2.3 and written back as 2.3", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root);
    for (const row of SAMPLE_ROWS) writeJsonFile(projectFile(root, "tasks", `${row.id}.json`), downgradeTo21(readTask(root, row.id)));
    const checked = run(root, "check", "--root", root);
    assert.equal(checked.code, 0, checked.out);
    assert.equal(run(root, "set", "--root", root, "DM-003", "doing").code, 0);
    const migrated = readTask(root, "DM-003");
    assert.equal(migrated.schema_version, "2.3");
    assert.equal(migrated.tracking.parent_id, null);
    assert.equal(migrated.acceptance_criteria[0].result, null);
    // A task that was done before 2.2 has no results to show: "not_recorded", and check accepts it.
    assert.equal(readTask(root, "DM-001").schema_version, "2.1");
    assert.match(run(root, "show", "--root", root, "DM-001").out, /AC-001 \[not_recorded\]/);
    assert.equal(run(root, "check", "--root", root).code, 0);
  });
});

test("a 2.1 task with tracking.execution_history.max_attempts passes check after build", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root);
    const taskPath = projectFile(root, "tasks", "DM-003.json");
    const old = downgradeTo21(readTask(root, "DM-003"));
    old.tracking.execution_history = { ...old.tracking.execution_history, max_attempts: 3 };
    writeJsonFile(taskPath, { ...old, schema_version: "2.1" });
    const built = run(root, "build", "--root", root);
    assert.equal(built.code, 0, built.out);
    assert.equal("max_attempts" in readTask(root, "DM-003").tracking.execution_history, false);
    const checked = run(root, "check", "--root", root);
    assert.equal(checked.code, 0, checked.out);
  });
});

test("build reports a customised fixed block of a 2.2 file and stays silent for an unmodified one", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root);
    const template = readTemplate();
    const customised = { ...readTask(root, "DM-003"), schema_version: "2.2", execution: structuredClone(template.execution), output: template.output };
    customised.execution.failure_handling.retry_policy.max_attempts = 9;
    writeJsonFile(projectFile(root, "tasks", "DM-003.json"), customised);
    // An untouched 2.2 file carries the 2.2 wording of the texts the template changed since: three in 2.3, then the
    // ambiguity policy and the implementation rules of the task rules.
    const execution22 = structuredClone(template.execution);
    execution22.workflow.find((step) => step.step === "report").action = "Produce the required structured execution report with verification evidence.";
    execution22.failure_handling.ambiguity_policy =
      "Use explicit requirements and repository evidence. Do not invent requirements. Report unresolved material ambiguities that prevent correct implementation.";
    const output22 = structuredClone(template.output);
    output22.format = "json";
    output22.reporting_rules[0] = "Return valid JSON without additional Markdown formatting.";
    const rules22 = [
      "Inspect the existing implementation before modifying files.",
      "Prefer existing abstractions, components, and dependencies.",
      "Implement the smallest complete change satisfying all requirements.",
      "Follow existing error-handling, asynchronous programming, and dependency-injection conventions where applicable.",
      "Avoid speculative functionality and unsupported assumptions.",
      "Avoid unnecessary abstractions and complexity.",
      "Keep changes directly related to the task objective.",
    ];
    const task22 = readTask(root, "DM-001");
    const unmodified = {
      ...task22,
      schema_version: "2.2",
      implementation: { ...task22.implementation, rules: rules22 },
      execution: execution22,
      output: output22,
    };
    writeJsonFile(projectFile(root, "tasks", "DM-001.json"), unmodified);
    // Reads stay silent: only a command that writes the file reports what it drops.
    for (const command of [["show", "DM-001"], ["show", "DM-003"], ["check"]]) {
      const read = run(root, ...command.slice(0, 1), "--root", root, ...command.slice(1));
      assert.doesNotMatch(read.out, /differed/, `${command.join(" ")}: ${read.out}`);
    }
    const built = run(root, "build", "--root", root);
    assert.equal(built.code, 0, built.out);
    assert.match(built.out, /DM-003: execution differed from the template and was dropped/);
    assert.doesNotMatch(built.out, /DM-001: .*differed/);
    assert.doesNotMatch(built.out, /DM-003: output differed/);
  });
});

test("add creates one task from options and rebuilds the index", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root);
    const added = run(
      root, "add", "--root", root, "DM-005", "--title", "Fifth", "--objective", "Do the fifth thing.",
      "--depends-on", "DM-003, DM-004", "--files", "src\\fifth.mjs=the code", "--files", "tests/fifth.test.mjs=its test",
      "--criteria", "Fifth works.", "--criteria", "Fifth is tested.", "--verify", "unit_test",
      "--requirements", "FR-009=Fifth does the thing.", "--requirements", "BR-002=Never negative.", "--requirements", "Plain text.",
    );
    assert.equal(added.code, 0, added.out);
    const task = readTask(root, "DM-005");
    assert.equal(task.schema_version, "2.3");
    assert.equal(task.tracking.execution_order, 50);
    assert.equal(task.tracking.status, "todo");
    assert.deepEqual(task.tracking.depends_on, ["DM-003", "DM-004"]);
    assert.deepEqual(task.context.relevant_files, [
      { path: "src/fifth.mjs", purpose: "the code" },
      { path: "tests/fifth.test.mjs", purpose: "its test" },
    ]);
    assert.deepEqual(task.acceptance_criteria.map((item) => [item.id, item.verification_method]), [["AC-001", "unit_test"], ["AC-002", "unit_test"]]);
    assert.deepEqual(task.requirements.functional.map((item) => item.id), ["FR-009", "FR-L002"]);
    assert.deepEqual(task.acceptance_criteria[0].requirement_ids, ["FR-009", "FR-L002"]);
    assert.deepEqual(task.requirements.business_rules.map((item) => item.id), ["BR-002"]);
    assert.ok(readJsonFile(projectFile(root, "tasks", "index.json")).tasks.some((item) => item.task_id === "DM-005"));
    assert.match(fs.readFileSync(projectFile(root, "TASKS.md"), "utf8"), /\*\*DM-005\*\*/);
    assert.equal(run(root, "check", "--root", root).code, 0);
    assert.equal(run(root, "add", "--root", root, "DM-006", "--title", "Sixth", "--objective", "x", "--order", "55.5").code, 0);
    assert.equal(readTask(root, "DM-006").tracking.execution_order, 55.5);
  });
});

test("add refuses a taken id, a bad dependency, a bad option and writes nothing then", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root);
    const before = snapshot(projectFile(root));
    const base = ["add", "--root", root];
    const cases = [
      [[...base, "DM-003", "--title", "T", "--objective", "O"], /DM-003 already exists/],
      [[...base, "DM-009", "--title", "T", "--objective", "O", "--depends-on", "DM-404"], /depends_on unknown task DM-404/],
      [[...base, "DM-009", "--title", "T", "--objective", "O", "--depends-on", "DM-009"], /depends_on itself/],
      [[...base, "DM-009", "--title", "T", "--objective", "O", "--order", "soon"], /--order must be a number/],
      [[...base, "DM-009", "--title", "T", "--objective", "O", "--files", "no-purpose"], /use path=purpose/],
      [[...base, "DM-009", "--title", "T", "--objective", "O", "--verify", "unit_test"], /--verify needs --criteria/],
      [[...base, "DM-009", "--title", "T", "--objective", "O", "--requirements", "NFR-001=fast"], /only FR- and BR- IDs/],
      [[...base, "DM:009", "--title", "T", "--objective", "O"], /not a safe file name/],
      [[...base, "DM-009", "--title", "T"], /needs --title and --objective/],
      [[...base, "DM-009", "--title", "T", "--objective", "O", "--depends-on", "DM-001", "--no-depends-on"], /exclude each other/],
    ];
    for (const [args, pattern] of cases) {
      const result = run(root, ...args);
      assert.equal(result.code, 1, args.join(" "));
      assert.match(result.out, pattern, args.join(" "));
    }
    assert.deepEqual(snapshot(projectFile(root)), before);
  });
});

test("edit changes content fields and never the status", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root);
    assert.equal(run(root, "set", "--root", root, "DM-003", "doing").code, 0);
    const edited = run(
      root, "edit", "--root", root, "DM-003", "--title", "New title", "--objective", "New objective.", "--order", "35",
      "--depends-on", "DM-001", "--files", "src/a.mjs=code", "--criteria", "It works.", "--verify", "integration_test",
      "--requirements", "FR-004=Does it.",
    );
    assert.equal(edited.code, 0, edited.out);
    const task = readTask(root, "DM-003");
    assert.equal(task.task.title, "New title");
    assert.equal(task.task.objective, "New objective.");
    assert.equal(task.tracking.execution_order, 35);
    assert.equal(task.tracking.status, "doing");
    assert.deepEqual(task.tracking.depends_on, ["DM-001"]);
    assert.deepEqual(task.context.relevant_files, [{ path: "src/a.mjs", purpose: "code" }]);
    assert.deepEqual(task.acceptance_criteria[0], {
      id: "AC-001", requirement_ids: ["FR-004"], description: "It works.", verification_method: "integration_test", result: null,
    });
    assert.deepEqual(task.requirements.functional, [{ id: "FR-004", description: "Does it." }]);
    assert.equal(readJsonFile(projectFile(root, "tasks", "index.json")).tasks.find((item) => item.task_id === "DM-003").title, "New title");
    assert.equal(run(root, "check", "--root", root).code, 0);

    const cleared = run(root, "edit", "--root", root, "DM-003", "--no-depends-on");
    assert.equal(cleared.code, 0, cleared.out);
    assert.deepEqual(readTask(root, "DM-003").tracking.depends_on, []);
    assert.equal(run(root, "check", "--root", root).code, 0);
  });
});

test("edit refuses unknown ids, bad dependencies, empty edits and a done task's criteria, and changes nothing", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root);
    const before = snapshot(projectFile(root));
    const cases = [
      [["DM-404", "--title", "x"], /no task file/],
      [["DM-003"], /edit needs/],
      [["DM-003", "--depends-on", "DM-404"], /depends_on unknown task DM-404/],
      [["DM-003", "--depends-on", "DM-003"], /depends_on itself/],
      [["DM-003", "--depends-on", "DM-004"], /dependency cycle: DM-003 -> DM-004 -> DM-003/],
      [["DM-003", "--depends-on", "DM-004", "--no-depends-on"], /exclude each other/],
      [["DM-004", "--order", "20"], /depends_on DM-003, which is ordered later/],
      [["DM-003", "--title", "  "], /--title must not be empty/],
      [["DM-001", "--criteria", "Changed."], /DM-001 is done: its criteria cannot change/],
      [["DM-003", "--requirements", "NFR-001=x"], /only FR- and BR- IDs/],
    ];
    for (const [args, pattern] of cases) {
      const result = run(root, "edit", "--root", root, ...args);
      assert.equal(result.code, 1, args.join(" "));
      assert.match(result.out, pattern, args.join(" "));
    }
    assert.deepEqual(snapshot(projectFile(root)), before);
  });
});

test("drop sets the dropped status, frees its dependants and covers nothing", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root);
    assert.equal(run(root, "drop", "--root", root, "DM-003").code, 1);
    const dropped = run(root, "drop", "--root", root, "DM-003", "--reason", "not needed");
    assert.equal(dropped.code, 0, dropped.out);
    const task = readTask(root, "DM-003");
    assert.equal(task.tracking.status, "dropped");
    assert.equal(task.tracking.execution_history.resume_note, "dropped: not needed");
    assert.equal(run(root, "check", "--root", root).code, 0);
    // DM-004 waited for DM-003; a dropped task no longer holds it back.
    assert.equal(readJsonFile(projectFile(root, "tasks", "index.json")).resume_task_id, "DM-004");
    const markdown = fs.readFileSync(projectFile(root, "TASKS.md"), "utf8");
    assert.match(markdown, /\[-\] \*\*DM-003\*\* Next thing \(dropped\)/);
    assert.match(markdown, /Dropped: 1/);
    assert.match(markdown, /Open: 2 · Done: 1/);
    assert.equal(run(root, "set", "--root", root, "DM-004", "doing").code, 0);

    assert.match(run(root, "drop", "--root", root, "DM-003", "--reason", "again").out, /already dropped/);
    assert.match(run(root, "drop", "--root", root, "DM-001", "--reason", "late").out, /done task cannot be dropped/);
    assert.match(run(root, "set", "--root", root, "DM-003", "todo").out, /is dropped/);
    assert.match(run(root, "edit", "--root", root, "DM-003", "--title", "x").out, /is dropped/);
    assert.match(run(root, "drop", "--root", root, "DM-404", "--reason", "x").out, /no task file/);
  });
});

test("split imports subtasks below the parent and makes the parent the integration step", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root);
    const rows = [
      { id: "DM-003-a", title: "Interface", objective: "Write the interface." },
      { id: "DM-003-b", title: "Implementation", objective: "Implement it.", depends_on: ["DM-003-a"] },
    ];
    const split = run(root, "split", "--root", root, "DM-003", writeRows(dir, rows));
    assert.equal(split.code, 0, split.out);
    const first = readTask(root, "DM-003-a");
    const second = readTask(root, "DM-003-b");
    assert.equal(first.tracking.parent_id, "DM-003");
    assert.equal(second.tracking.parent_id, "DM-003");
    assert.ok(first.tracking.execution_order < second.tracking.execution_order);
    assert.ok(second.tracking.execution_order < readTask(root, "DM-003").tracking.execution_order);
    assert.ok(first.tracking.execution_order > readTask(root, "DM-002").tracking.execution_order);
    assert.deepEqual(readTask(root, "DM-003").tracking.depends_on, ["DM-003-a", "DM-003-b"]);
    assert.equal(readTask(root, "DM-003").tracking.status, "todo");
    assert.equal(readJsonFile(projectFile(root, "tasks", "index.json")).resume_task_id, "DM-003-a");
    assert.equal(run(root, "check", "--root", root).code, 0);
    assert.equal(run(root, "set", "--root", root, "DM-003", "doing").code, 1);
  });
});

test("split refuses a taken id, a bad order, a dependency on the parent and a closed parent, and writes nothing", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root);
    const before = snapshot(projectFile(root));
    const cases = [
      ["DM-003", [{ id: "DM-004", title: "T", objective: "O" }], /DM-004 already exists/],
      ["DM-003", [{ id: "DM-003-a", title: "T", objective: "O", order: 31 }], /must be below DM-003's order 30/],
      ["DM-003", [{ id: "DM-003-a", title: "T", objective: "O", depends_on: ["DM-003"] }], /dependency cycle: DM-003 -> DM-003-a -> DM-003/],
      ["DM-003", [{ id: "DM-003-a", title: "T", objective: "O", depends_on: ["DM-404"] }], /depends_on unknown task DM-404/],
      ["DM-003", [{ id: "DM-003-a", title: "T", objective: "O" }, { id: "DM-003-a", title: "T", objective: "O" }], /duplicate id DM-003-a/],
      ["DM-003", [], /holds no rows/],
      ["DM-003", [{ id: "DM-003-a", title: "T" }], /needs id, title and objective/],
      ["DM-001", [{ id: "DM-001-a", title: "T", objective: "O" }], /DM-001 is done: it cannot be split/],
      ["DM-404", [{ id: "DM-404-a", title: "T", objective: "O" }], /no task file/],
    ];
    for (const [parentId, rows, pattern] of cases) {
      const result = run(root, "split", "--root", root, parentId, writeRows(dir, rows));
      assert.equal(result.code, 1, parentId);
      assert.match(result.out, pattern);
    }
    assert.deepEqual(snapshot(projectFile(root)), before);
  });
});

test("next prints the resume task and show prints one task's details", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    const rows = [
      { id: "DM-001", title: "First", objective: "Do first.", files: [{ path: "src/a.mjs", purpose: "code" }], commands: [{ command: "npm run lint", purpose: "lint" }] },
      { id: "DM-002", title: "Second", objective: "Do second.", depends_on: ["DM-001"] },
    ];
    importSample(dir, root, rows);
    const next = run(root, "next", "--root", root);
    assert.equal(next.code, 0, next.out);
    assert.match(next.out, /next task: DM-001 First/);
    assert.match(next.out, /objective: Do first\./);
    assert.match(next.out, /file: tasks\/DM-001\.json/);

    const shown = run(root, "show", "--root", root, "DM-002");
    assert.equal(shown.code, 0, shown.out);
    assert.match(shown.out, /^DM-002 Second/);
    assert.match(shown.out, /status: todo \(order 20\)/);
    assert.match(shown.out, /depends_on: DM-001 \(todo\)/);
    assert.match(shown.out, /AC-001 \[no result\] Do second\./);
    const shownFirst = run(root, "show", "--root", root, "DM-001").out;
    assert.match(shownFirst, /- src\/a\.mjs - code/);
    assert.match(shownFirst, /- npm run lint - lint/);
    assert.match(shownFirst, /- npm test - tests/);
    assert.match(run(root, "show", "--root", root, "DM-404").out, /no task file/);

    assert.equal(run(root, "set", "--root", root, "DM-001", "done", "--result", "AC-001=pass:ok").code, 0);
    assert.equal(run(root, "set", "--root", root, "DM-002", "done", "--result", "AC-001=pass:ok").code, 0);
    assert.match(run(root, "next", "--root", root).out, /all tasks are done/);
    assert.match(run(root, "show", "--root", root, "DM-001").out, /AC-001 \[pass: ok\]/);
  });
});

test("set done stores a result per criterion and check requires them", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    const rows = [
      {
        id: "DM-001",
        title: "Two criteria",
        objective: "x",
        ac: [
          { description: "First.", verification_method: "unit_test" },
          { description: "Second.", verification_method: "benchmark" },
        ],
      },
    ];
    importSample(dir, root, rows);
    const none = run(root, "set", "--root", root, "DM-001", "done");
    assert.equal(none.code, 1);
    assert.match(none.out, /done needs a result for AC-001, AC-002/);
    const partial = run(root, "set", "--root", root, "DM-001", "done", "--result", "AC-001=pass:ran it");
    assert.equal(partial.code, 1);
    assert.match(partial.out, /done needs a result for AC-002/);
    const failing = run(root, "set", "--root", root, "DM-001", "done", "--result", "AC-001=pass:ran it", "--result", "AC-002=fail:too slow");
    assert.equal(failing.code, 1);
    assert.match(failing.out, /AC-002 failed, so the task is not done/);
    assert.equal(readTask(root, "DM-001").tracking.status, "todo");

    // A failing result can be stored on a task that is not done.
    assert.equal(run(root, "set", "--root", root, "DM-001", "blocked", "--result", "AC-002=fail:too slow").code, 0);
    assert.deepEqual(readTask(root, "DM-001").acceptance_criteria[1].result, { status: "fail", evidence: "too slow" });

    const passed = run(root, "set", "--root", root, "DM-001", "done", "--result", "AC-001=pass:ran it", "--result", 'AC-002=pass:"0.8 s, under 1 s"');
    assert.equal(passed.code, 0, passed.out);
    assert.deepEqual(readTask(root, "DM-001").acceptance_criteria.map((item) => item.result), [
      { status: "pass", evidence: "ran it" },
      { status: "pass", evidence: "0.8 s, under 1 s" },
    ]);
    assert.equal(run(root, "check", "--root", root).code, 0);

    // Hand-removing a result from a done task is a check problem; leaving done clears the results.
    const filePath = projectFile(root, "tasks", "DM-001.json");
    const task = readJsonFile(filePath);
    task.acceptance_criteria[0].result = null;
    writeJsonFile(filePath, task);
    const checked = run(root, "check", "--root", root);
    assert.equal(checked.code, 1);
    assert.match(checked.out, /AC-001 has no result, but the task is done/);
    task.acceptance_criteria[0].result = { status: "fail", evidence: "x" };
    writeJsonFile(filePath, task);
    assert.match(run(root, "check", "--root", root).out, /AC-001 failed, but the task is done/);
    assert.equal(run(root, "set", "--root", root, "DM-001", "todo").code, 0);
    assert.deepEqual(readTask(root, "DM-001").acceptance_criteria.map((item) => item.result), [null, null]);
  });
});

test("set refuses malformed results and criteria the task does not have", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root, [{ id: "DM-001", title: "One", objective: "x" }]);
    const before = snapshot(projectFile(root));
    const cases = [
      [["AC-001"], /malformed/],
      [["AC-001=maybe:x"], /malformed/],
      [["AC-001=pass"], /malformed/],
      [["AC-001=pass:"], /malformed/],
      [['AC-001=pass:""'], /malformed/],
      [["AC-009=pass:x"], /AC-009 is not a criterion of this task/],
      [["AC-001=pass:x", "AC-001=fail:y"], /names AC-001 twice/],
    ];
    for (const [resultValues, pattern] of cases) {
      const args = ["set", "--root", root, "DM-001", "done"];
      resultValues.forEach((value) => args.push("--result", value));
      const result = run(root, ...args);
      assert.equal(result.code, 1, resultValues.join(" "));
      assert.match(result.out, pattern);
    }
    assert.deepEqual(snapshot(projectFile(root)), before);
  });
});

test("set doing and done refuse an open dependency unless --force", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root);
    for (const status of ["doing", "done"]) {
      const refused = run(root, "set", "--root", root, "DM-004", status, "--result", "AC-001=pass:ok");
      assert.equal(refused.code, 1, status);
      assert.match(refused.out, /depends on DM-003, which is not done \(use --force/);
    }
    assert.equal(readTask(root, "DM-004").tracking.status, "todo");
    // Other statuses are not held back.
    assert.equal(run(root, "set", "--root", root, "DM-004", "blocked", "--error", "waiting").code, 0);
    assert.equal(run(root, "set", "--root", root, "DM-004", "doing", "--force").code, 0);
    assert.equal(readTask(root, "DM-004").tracking.status, "doing");
    assert.equal(run(root, "set", "--root", root, "DM-003", "done", "--result", "AC-001=pass:ok").code, 0);
    assert.equal(run(root, "set", "--root", root, "DM-004", "done", "--result", "AC-001=pass:ok").code, 0);
  });
});

test("check reports dependency cycles, self dependencies and a dependency on a later-ordered task", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root, [
      { id: "DM-001", title: "A", objective: "x" },
      { id: "DM-002", title: "B", objective: "x" },
      { id: "DM-003", title: "C", objective: "x" },
    ]);
    assert.equal(run(root, "check", "--root", root).code, 0);
    const change = (id, edit) => {
      const task = readTask(root, id);
      edit(task);
      writeJsonFile(projectFile(root, "tasks", `${id}.json`), task);
    };
    change("DM-001", (task) => (task.tracking.depends_on = ["DM-002"]));
    change("DM-002", (task) => (task.tracking.depends_on = ["DM-003"]));
    change("DM-003", (task) => (task.tracking.depends_on = ["DM-001", "DM-003"]));
    const checked = run(root, "check", "--root", root);
    assert.equal(checked.code, 1);
    assert.match(checked.out, /dependency cycle: DM-001 -> DM-002 -> DM-003 -> DM-001/);
    assert.match(checked.out, /tasks\/DM-003\.json: depends_on itself/);
    assert.match(checked.out, /tasks\/DM-001\.json: depends_on DM-002, which is ordered later/);
    assert.match(checked.out, /tasks\/DM-002\.json: depends_on DM-003, which is ordered later/);
    assert.doesNotMatch(checked.out, /tasks\/DM-003\.json: depends_on DM-001, which is ordered later/);
  });
});

const REQUIREMENTS_TEXT = [
  "# Requirements",
  "| ID | Requirement | Source | Verification |",
  "|---|---|---|---|",
  "| FR-001 | Shows the list. | owner 2026-11-24 | unit_test |",
  "| **FR-002** | Sorts the list. | docs/spec.md | `unit_test`, e2e_test |",
  "| FR-003 | Exports the list. | owner | dropped: not needed |",
  "| ID | Category | Requirement | Target | Verification |",
  "|---|---|---|---|---|",
  "| NFR-001 | performance | Renders fast. | <= 200 ms | benchmark |",
  "| NFR-002 | accessibility | Usable. | WCAG 2.2 AA | manual_verification |",
  "| ID | Rule | Source | Verification |",
  "|---|---|---|---|",
  "| BR-001 | Never negative. | owner | unit_test |",
  "| ID | Case | Expected behaviour | Guards | Verification |",
  "|---|---|---|---|---|",
  "| EC-001 | Empty list | Shows a hint | FR-001 | unit_test |",
  "| ID | Assumption |",
  "|---|---|",
  "| A-001 | anything goes here |",
  "",
].join("\n");

let requirementsProjectCount = 0;

function runRequirements(dir, text) {
  requirementsProjectCount += 1;
  const root = makeProject(path.join(dir, `repo-${requirementsProjectCount}`));
  fs.writeFileSync(projectFile(root, "REQUIREMENTS.md"), text);
  return run(root, "requirements", "--root", root);
}

test("requirements accepts the skill's table format, including dropped rows and bold IDs", () => {
  withTempDir((dir) => {
    const result = runRequirements(dir, REQUIREMENTS_TEXT);
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, /ok: 7 requirement row\(s\) checked/);
    const root = makeProject(path.join(dir, "empty"));
    assert.match(run(root, "requirements", "--root", root).out, /REQUIREMENTS\.md not found/);
  });
});

test("requirements reports each broken rule with its line", () => {
  withTempDir((dir) => {
    const broken = REQUIREMENTS_TEXT
      .replace("| FR-001 | Shows the list. | owner 2026-11-24 | unit_test |", "| FR-001 | Shows the list. |  | unit_test |")
      .replace("| **FR-002** |", "| FR-001 |")
      .replace("| NFR-001 | performance | Renders fast. | <= 200 ms | benchmark |", "| NFR-001 | performance | Renders fast. | fast | benchmark |")
      .replace("| NFR-002 | accessibility | Usable. | WCAG 2.2 AA | manual_verification |", "| NFR-02 | accessibility | Usable. | 1 s | testing |")
      .replace("| BR-001 | Never negative. | owner | unit_test |", "| BR-001 | Never negative. | owner |  |")
      .replace("| EC-001 | Empty list | Shows a hint | FR-001 | unit_test |", "| EC-001 | Empty list | Shows a hint | FR-099 | unit_test |\n| EC-002 | Null | Rejected | none | unit_test |");
    const result = runRequirements(dir, broken);
    assert.equal(result.code, 1);
    assert.match(result.out, /REQUIREMENTS\.md:4: FR-001 has no source/);
    assert.match(result.out, /REQUIREMENTS\.md:5: FR-001 is already used on line 4/);
    assert.match(result.out, /REQUIREMENTS\.md:9: NFR-001 needs a measurable target/);
    assert.match(result.out, /REQUIREMENTS\.md:10: NFR-02 is not a well-formed NFR-### ID/);
    assert.match(result.out, /REQUIREMENTS\.md:10: NFR-02 verification "testing" is not one of unit_test/);
    assert.match(result.out, /REQUIREMENTS\.md:13: BR-001 has no verification method/);
    assert.match(result.out, /REQUIREMENTS\.md:16: EC-001 guards FR-099, which is not a row of REQUIREMENTS\.md/);
    assert.match(result.out, /REQUIREMENTS\.md:17: EC-002 guards no functional requirement/);
    assert.match(result.out, /8 problem\(s\)/);
    const wrongTable = runRequirements(dir, "| ID | Requirement | Source | Verification |\n|---|---|---|---|\n| BR-001 | Wrong table. | owner | unit_test |\n");
    assert.match(wrongTable.out, /BR-001 is not a well-formed FR-### ID/);
    assert.match(runRequirements(dir, "# Nothing here\n").out, /no requirement rows found/);
  });
});

test("requirements and coverage read the same REQUIREMENTS.md", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    fs.writeFileSync(projectFile(root, "REQUIREMENTS.md"), COVERAGE_REQUIREMENTS);
    assert.match(run(root, "coverage", "--root", root).out, /FR-001: no task covers it/);
    const requirements = run(root, "requirements", "--root", root);
    assert.equal(requirements.code, 0, requirements.out);
    assert.match(requirements.out, /ok: 5 requirement row\(s\) checked/);
  });
});

// ---------- fix round: split, edit scope, ids, import orders ----------

test("split keeps the parent's own prerequisites and gives them to every subtask", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root, [
      { id: "DM-001", title: "A", objective: "x" },
      { id: "DM-002", title: "B", objective: "x", depends_on: ["DM-001"] },
      { id: "DM-003", title: "Parent", objective: "x", depends_on: ["DM-002"] },
    ]);
    const rows = [
      { id: "DM-003-a", title: "One", objective: "x" },
      { id: "DM-003-b", title: "Two", objective: "x", depends_on: ["DM-003-a", "DM-002"] },
    ];
    const split = run(root, "split", "--root", root, "DM-003", writeRows(dir, rows));
    assert.equal(split.code, 0, split.out);
    assert.deepEqual(readTask(root, "DM-003").tracking.depends_on, ["DM-002", "DM-003-a", "DM-003-b"]);
    assert.deepEqual(readTask(root, "DM-003-a").tracking.depends_on, ["DM-002"]);
    assert.deepEqual(readTask(root, "DM-003-b").tracking.depends_on, ["DM-002", "DM-003-a"]);
    assert.equal(run(root, "check", "--root", root).code, 0);
  });
});

test("split sends a doing parent back to todo, and next skips a doing task that waits for a dependency", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root);
    assert.equal(run(root, "set", "--root", root, "DM-003", "doing").code, 0);
    const rows = [{ id: "DM-003-a", title: "One", objective: "x" }];
    assert.equal(run(root, "split", "--root", root, "DM-003", writeRows(dir, rows)).code, 0);
    assert.equal(readTask(root, "DM-003").tracking.status, "todo");
    assert.match(run(root, "next", "--root", root).out, /next task: DM-003-a/);

    // A forced doing task whose dependency is still open is not the resume point.
    assert.equal(run(root, "set", "--root", root, "DM-004", "doing", "--force").code, 0);
    assert.match(run(root, "next", "--root", root).out, /next task: DM-003-a/);
    assert.equal(readJsonFile(projectFile(root, "tasks", "index.json")).resume_task_id, "DM-003-a");
  });
});

test("a second split of the same parent gets orders between the first subtasks and the parent", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root);
    const first = [{ id: "DM-003-a", title: "One", objective: "x" }, { id: "DM-003-b", title: "Two", objective: "x" }];
    const second = [{ id: "DM-003-c", title: "Three", objective: "x" }, { id: "DM-003-d", title: "Four", objective: "x" }];
    assert.equal(run(root, "split", "--root", root, "DM-003", writeRows(dir, first)).code, 0);
    const secondPath = path.join(dir, "second.json");
    fs.writeFileSync(secondPath, JSON.stringify(second));
    assert.equal(run(root, "split", "--root", root, "DM-003", secondPath).code, 0);
    const orders = ["DM-002", "DM-003-a", "DM-003-b", "DM-003-c", "DM-003-d", "DM-003"].map((id) => readTask(root, id).tracking.execution_order);
    assert.deepEqual([...orders].sort((left, right) => left - right), orders);
    assert.equal(new Set(orders).size, orders.length);
    assert.equal(run(root, "check", "--root", root).code, 0);
  });
});

test("split fails clearly when there is no room below the parent", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root);
    assert.equal(run(root, "add", "--root", root, "DM-009", "--title", "Tight", "--objective", "x", "--order", "29.9999").code, 0);
    const before = snapshot(projectFile(root));
    const rows = [{ id: "DM-003-a", title: "One", objective: "x" }];
    const result = run(root, "split", "--root", root, "DM-003", writeRows(dir, rows));
    assert.equal(result.code, 1);
    assert.match(result.out, /no room for 1 subtask\(s\) between orders 29\.9999 and 30/);
    assert.deepEqual(snapshot(projectFile(root)), before);
  });
});

test("edit checks the tasks that depend on the edited one", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root);
    const before = snapshot(projectFile(root));
    const result = run(root, "edit", "--root", root, "DM-003", "--order", "50");
    assert.equal(result.code, 1);
    assert.match(result.out, /tasks\/DM-004\.json: depends_on DM-003, which is ordered later/);
    assert.deepEqual(snapshot(projectFile(root)), before);
  });
});

test("edit --requirements drops removed IDs from the criteria and keeps the results", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    const rows = [
      {
        id: "DM-001",
        title: "Requirements",
        objective: "x",
        status: "done",
        fr: [{ id: "FR-001", description: "One." }, { id: "FR-002", description: "Two." }],
        ac: [
          { description: "Both.", verification_method: "unit_test", requirement_ids: ["FR-001", "FR-002"] },
          { description: "Only the first.", verification_method: "unit_test", requirement_ids: ["FR-001"] },
        ],
      },
    ];
    importSample(dir, root, rows);
    const edited = run(root, "edit", "--root", root, "DM-001", "--requirements", "FR-002=Two, kept.");
    assert.equal(edited.code, 0, edited.out);
    const task = readTask(root, "DM-001");
    assert.deepEqual(task.requirements.functional.map((item) => item.id), ["FR-002"]);
    assert.deepEqual(task.acceptance_criteria.map((item) => item.requirement_ids), [["FR-002"], ["FR-002"]]);
    assert.deepEqual(task.acceptance_criteria.map((item) => item.result.status), ["not_recorded", "not_recorded"]);
    assert.equal(run(root, "check", "--root", root).code, 0);
  });
});

test("task IDs that differ only in case are the same ID", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root);
    const before = snapshot(projectFile(root));
    const duplicate = run(root, "import", "--root", root, writeRows(dir, [{ id: "DM-009", title: "A", objective: "x" }, { id: "dm-009", title: "B", objective: "x" }]));
    assert.equal(duplicate.code, 1);
    assert.match(duplicate.out, /duplicate id dm-009/);
    const exists = run(root, "import", "--root", root, writeRows(dir, [{ id: "dm-003", title: "A", objective: "x" }]));
    assert.equal(exists.code, 1);
    assert.match(exists.out, /DM-003\.json exists/);
    assert.match(run(root, "add", "--root", root, "dm-003", "--title", "A", "--objective", "x").out, /already exists/);
    const rows = [{ id: "dm-003-a", title: "A", objective: "x" }, { id: "DM-003-A", title: "B", objective: "x" }];
    assert.match(run(root, "split", "--root", root, "DM-003", writeRows(dir, rows)).out, /duplicate id DM-003-A/);
    assert.match(run(root, "split", "--root", root, "DM-003", writeRows(dir, [{ id: "dm-004", title: "A", objective: "x" }])).out, /already exists/);
    assert.deepEqual(snapshot(projectFile(root)), before);
  });
});

test("a second import without orders continues after the highest existing order", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root);
    const more = [{ id: "DM-005", title: "Five", objective: "x" }, { id: "DM-006", title: "Six", objective: "x" }];
    const morePath = path.join(dir, "more.json");
    fs.writeFileSync(morePath, JSON.stringify(more));
    assert.equal(run(root, "import", "--root", root, morePath).code, 0);
    assert.equal(readTask(root, "DM-005").tracking.execution_order, 50);
    assert.equal(readTask(root, "DM-006").tracking.execution_order, 60);
  });
});

test("split refuses rows with status done and writes nothing", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root);
    const before = snapshot(projectFile(root));
    const rows = [{ id: "DM-003-a", title: "One", objective: "x", status: "done" }];
    const result = run(root, "split", "--root", root, "DM-003", writeRows(dir, rows));
    assert.equal(result.code, 1);
    assert.match(result.out, /a subtask cannot start as done/);
    assert.deepEqual(snapshot(projectFile(root)), before);
  });
});

test("split writes the parent before its subtasks", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root);
    const rows = [{ id: "DM-003-a", title: "One", objective: "x" }, { id: "DM-003-b", title: "Two", objective: "x" }];
    assert.equal(run(root, "split", "--root", root, "DM-003", writeRows(dir, rows)).code, 0);
    const modified = (id) => fs.statSync(projectFile(root, "tasks", `${id}.json`)).mtimeMs;
    // File times can tie, but the parent is never newer than a subtask.
    assert.ok(modified("DM-003") <= modified("DM-003-a"));
    assert.ok(modified("DM-003") <= modified("DM-003-b"));
  });
});

// ---------- audit 3: row fields, locking, labels, stored notes, broken files, fixed texts, pipes, commits ----------

function runWithEnv(cwd, extraEnv, ...args) {
  const result = spawnSync(process.execPath, [TOOL, ...args], {
    cwd,
    encoding: "utf8",
    timeout: COMMAND_TIMEOUT_MS,
    env: { ...process.env, TZ: "UTC", ...extraEnv },
  });
  return { code: result.status, out: result.stdout + result.stderr };
}

function runAsync(cwd, ...args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [TOOL, ...args], { cwd, env: { ...process.env, TZ: "UTC" }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (out += chunk));
    child.on("close", (code) => resolve({ code, out }));
  });
}

function projectLockDir(root) {
  const hash = crypto.createHash("sha1").update(path.resolve(root).toLowerCase()).digest("hex").slice(0, 16);
  return path.join(os.tmpdir(), `agents-tasks-lock-${hash}`);
}

test("import and split refuse a row key that would be dropped silently, and write nothing", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    const before = snapshot(root);
    const misspelled = run(root, "import", "--root", root, writeRows(dir, [
      { id: "A-1", title: "One", objective: "One." },
      { id: "A-2", title: "Two", objective: "Two.", dependencies: ["A-1"], acceptance_criteria: [{ description: "c" }] },
    ]));
    assert.equal(misspelled.code, 1);
    assert.match(misspelled.out, /row 1: unknown field dependencies \(did you mean depends_on\?\)/);
    assert.deepEqual(snapshot(root), before);
    const other = run(root, "import", "--root", root, writeRows(dir, [{ id: "A-1", title: "One", objective: "One.", colour: "red" }]));
    assert.match(other.out, /row 0: unknown field colour; the fields are listed/);
    importSample(dir, root, [{ id: "A-1", title: "One", objective: "One." }]);
    const split = run(root, "split", "--root", root, "A-1", writeRows(dir, [{ id: "A-1a", title: "Part", objective: "Part.", criteria: ["x"] }]));
    assert.equal(split.code, 1);
    assert.match(split.out, /unknown field criteria \(did you mean ac\?\)/);
  });
});

test("every field of the Row fields list of skill project-tasks is accepted as a row key", () => {
  const skill = fs.readFileSync(path.join(REPO, "core", "skills", "project-tasks", "SKILL.md"), "utf8");
  const section = skill.split("## Row fields")[1].split("\n## ")[0];
  const names = new Set();
  for (const bullet of section.split("\n").filter((line) => line.startsWith("- "))) {
    // Names inside parentheses are the fields of a nested object; the sentence after the first full stop is prose.
    const list = bullet.split(/\.\s/)[0].replace(/\([^)]*\)/g, "");
    for (const match of list.matchAll(/`([a-z_]+)`/g)) names.add(match[1]);
  }
  assert.ok(names.size >= 35, `found ${names.size} names`);
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    for (const name of names) {
      const row = { id: "A-1", title: "One", objective: "One.", [name]: null };
      const result = run(root, "import", "--root", root, writeRows(dir, [row]), "--force");
      assert.doesNotMatch(result.out, /unknown field/, `${name}: ${result.out}`);
    }
  });
});

test("parallel set commands never leave TASKS.md or index.json stale", async () => {
  fs.mkdirSync(TEMP_BASE, { recursive: true });
  const dir = fs.mkdtempSync(path.join(TEMP_BASE, "test-"));
  try {
    const root = makeProject(path.join(dir, "repo"));
    const ids = ["P-1", "P-2", "P-3", "P-4", "P-5", "P-6"];
    importSample(dir, root, ids.map((id) => ({ id, title: `Task ${id}`, objective: `Do ${id}.` })));
    for (const status of ["blocked", "todo", "blocked", "todo"]) {
      const results = await Promise.all(ids.map((id) => runAsync(root, "set", "--root", root, id, status, "--note", `to ${status}`)));
      results.forEach((result) => assert.equal(result.code, 0, result.out));
      const checked = run(root, "check", "--root", root);
      assert.equal(checked.code, 0, `after ${status}: ${checked.out}`);
      const index = readJsonFile(projectFile(root, "tasks", "index.json"));
      assert.deepEqual(index.tasks.map((task) => task.status), ids.map(() => status));
    }
    assert.equal(fs.existsSync(projectLockDir(root)), false, "the lock folder is removed after the last command");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a lock left by a dead process is taken over, a live one makes set give up without changing anything", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root, [{ id: "L-1", title: "Lock", objective: "Lock." }]);
    const lockDir = projectLockDir(root);
    const deadChild = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
    const deadPid = Number(deadChild.stdout);
    fs.mkdirSync(lockDir);
    fs.writeFileSync(path.join(lockDir, "owner.json"), JSON.stringify({ pid: deadPid, startedAt: new Date().toISOString() }));
    try {
      const taken = run(root, "set", "--root", root, "L-1", "doing");
      assert.equal(taken.code, 0, taken.out);
      assert.equal(fs.existsSync(lockDir), false);

      fs.mkdirSync(lockDir);
      fs.writeFileSync(path.join(lockDir, "owner.json"), JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
      const before = snapshot(root);
      const blocked = runWithEnv(root, { TASKS_LOCK_WAIT_MS: "300" }, "set", "--root", root, "L-1", "blocked");
      assert.equal(blocked.code, 1);
      assert.match(blocked.out, /another tasks\.mjs run holds the project lock/);
      assert.deepEqual(snapshot(root), before);
      assert.equal(run(root, "next", "--root", root).code, 0, "a read-only command does not wait for the lock");
    } finally {
      fs.rmSync(lockDir, { recursive: true, force: true });
    }
  });
});

test("a project with no task says no tasks, not all done", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    assert.match(run(root, "next", "--root", root).out, /no tasks yet/);
    assert.equal(readJsonFile(projectFile(root, "tasks", "index.json")).resume_label, "no tasks");
    assert.match(fs.readFileSync(projectFile(root, "TASKS.md"), "utf8"), /\*\*Resume:\*\* no tasks yet\./);
    assert.equal(run(root, "check", "--root", root).code, 0);
    importSample(dir, root, [{ id: "N-1", title: "One", objective: "One." }]);
    assert.equal(run(root, "set", "--root", root, "N-1", "done", "--result", "AC-001=pass:ok").code, 0);
    assert.equal(readJsonFile(projectFile(root, "tasks", "index.json")).resume_label, "all done");
  });
});

test("show and next print what a blocked task stored, and the guidance and scope of a task", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root, [
      {
        id: "S-1",
        title: "Stored",
        objective: "Store things.",
        guidance: ["Use the adapter interface"],
        out_of_scope: ["the old importer"],
        restricted_paths: ["secrets/"],
        nfr: [{ category: "performance", description: "Fast enough", target: "<= 200 ms", verification_method: "benchmark" }],
      },
    ]);
    assert.equal(run(root, "set", "--root", root, "S-1", "blocked", "--error", "tests failed on CI", "--note", "rerun after the fix", "--base", "1111111", "--branch", "feat").code, 0);
    const shown = run(root, "show", "--root", root, "S-1").out;
    assert.match(shown, /resume_note: rerun after the fix/);
    assert.match(shown, /last_error: tests failed on CI/);
    assert.match(shown, /git: base 1111111, branch feat/);
    assert.match(shown, /guidance:\n {2}- Use the adapter interface/);
    assert.match(shown, /out_of_scope:\n {2}- the old importer/);
    assert.match(shown, /restricted_paths:\n {2}- secrets\//);
    assert.match(shown, /requirements:\n {2}- NFR-L001 Fast enough/);
    const next = run(root, "next", "--root", root).out;
    assert.match(next, /blocked: S-1 Stored/);
    assert.match(next, /resume_note: rerun after the fix/);
    assert.match(next, /last_error: tests failed on CI/);
    // A fresh task shows none of the optional lines.
    importSample(dir, root, [{ id: "S-2", title: "Plain", objective: "Plain." }]);
    assert.doesNotMatch(run(root, "show", "--root", root, "S-2").out, /resume_note|last_error|guidance|out_of_scope|restricted_paths|requirements:|git:/);
  });
});

test("check lists every unreadable task file; the other commands name them all; show still works", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root, [{ id: "B-1", title: "Good", objective: "Good." }]);
    fs.writeFileSync(projectFile(root, "tasks", "Z-1.json"), "{ broken");
    fs.writeFileSync(projectFile(root, "tasks", "Z-2.json"), "not json at all");
    const checked = run(root, "check", "--root", root);
    assert.equal(checked.code, 1);
    assert.match(checked.out, /tasks\/Z-1\.json: /);
    assert.match(checked.out, /tasks\/Z-2\.json: /);
    assert.match(checked.out, /2 problem\(s\)/);
    const goodFile = projectFile(root, "tasks", "B-1.json");
    const goodBefore = fs.readFileSync(goodFile, "utf8");
    for (const args of [["next"], ["build"], ["set", "B-1", "doing"], ["set", "B-1", "blocked"], ["set", "B-1", "doing", "--force"]]) {
      const result = run(root, ...args, "--root", root);
      assert.equal(result.code, 1, args.join(" "));
      assert.match(result.out, /2 task file\(s\) cannot be read/);
      assert.match(result.out, /tasks\/Z-1\.json/);
      assert.match(result.out, /tasks\/Z-2\.json/);
      assert.equal(result.out.includes(root), false, "no absolute path in the message");
    }
    assert.equal(fs.readFileSync(goodFile, "utf8"), goodBefore, "a broken file stops set before it writes");
    const shown = run(root, "show", "--root", root, "B-1");
    assert.equal(shown.code, 0, shown.out);
    assert.match(shown.out, /^B-1 Good/);
  });
});

// The 2.2 shape of a 2.3 task: the fixed texts of the template are copied back in.
function upgradeTo22(task) {
  const template = readTemplate();
  return {
    ...task,
    schema_version: "2.2",
    constraints: { ...task.constraints, repository_rules: ["old"] },
    implementation: { ...task.implementation, rules: ["old"] },
    validation: { ...task.validation, checks: ["old"], existing_test_failures: "old", unavailable_checks: "old" },
    execution: template.execution,
    output: template.output,
  };
}

test("a written 2.3 task file holds no output, execution or fixed rule texts", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root, [{ id: "R-1", title: "One", objective: "One." }]);
    const task = readTask(root, "R-1");
    assert.equal(task.schema_version, "2.3");
    for (const key of ["output", "execution"]) assert.equal(key in task, false, key);
    assert.equal("repository_rules" in task.constraints, false);
    assert.equal("rules" in task.implementation, false);
    for (const key of ["checks", "existing_test_failures", "unavailable_checks"]) assert.equal(key in task.validation, false, key);
    assert.equal(run(root, "check", "--root", root).code, 0);
    const added = run(root, "add", "--root", root, "R-2", "--title", "Two", "--objective", "Two.");
    assert.equal(added.code, 0, added.out);
    assert.equal("output" in readTask(root, "R-2"), false);
  });
});

test("build rewrites a 2.2 task file as 2.3 and check passes; show --full prints the fixed texts", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root, [{ id: "R-1", title: "One", objective: "One." }, { id: "R-2", title: "Two", objective: "Two." }]);
    const taskPath = projectFile(root, "tasks", "R-1.json");
    const expected = fs.readFileSync(taskPath, "utf8");
    writeJsonFile(taskPath, upgradeTo22(readJsonFile(taskPath)));
    assert.ok(fs.statSync(taskPath).size > expected.length);
    assert.equal(run(root, "check", "--root", root).code, 0, "an old file is read as 2.3");
    const built = run(root, "build", "--root", root);
    assert.equal(built.code, 0, built.out);
    assert.equal(fs.readFileSync(taskPath, "utf8"), expected, "the build drops the blocks and keeps everything else");
    assert.equal(run(root, "check", "--root", root).code, 0);
    const full = run(root, "show", "--root", root, "R-1", "--full");
    assert.equal(full.code, 0, full.out);
    assert.match(full.out, /fixed texts/);
    assert.match(full.out, /"max_attempts": 3/);
    assert.doesNotMatch(run(root, "show", "--root", root, "R-1").out, /fixed texts/);
  });
});

test("check still catches a broken field, a stray fixed-text block and a wrong schema_version", () => {
  withTempDir((dir) => {
    const root = makeProject(path.join(dir, "repo"));
    importSample(dir, root, [{ id: "R-1", title: "One", objective: "One." }]);
    const taskPath = projectFile(root, "tasks", "R-1.json");
    const original = readJsonFile(taskPath);
    const cases = [
      [(task) => { task.tracking.status = "finished"; }, /bad status finished/],
      [(task) => { delete task.validation.commands; }, /keys differ from the template/],
      [(task) => { task.output = { format: "json" }; }, /keys differ from the template/],
      [(task) => { task.schema_version = "2.4"; }, /schema_version must be 2\.3/],
    ];
    for (const [mutate, pattern] of cases) {
      const task = structuredClone(original);
      mutate(task);
      writeJsonFile(taskPath, task);
      const checked = run(root, "check", "--root", root);
      assert.equal(checked.code, 1, checked.out);
      assert.match(checked.out, pattern);
    }
  });
});

test("requirements reads an escaped pipe inside a cell and still reports a bad method on its own line", () => {
  withTempDir((dir) => {
    const good = [
      "| ID | Requirement | Source | Verification |",
      "|---|---|---|---|",
      "| FR-001 | Output `a \\| b` is shown | owner | unit_test |",
      "| FR-002 | Choice a \\| b works | owner | unit_test |",
      "",
    ].join("\n");
    const result = runRequirements(dir, good);
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, /ok: 2 requirement row\(s\) checked/);
    const bad = good.replace("| FR-002 | Choice a \\| b works | owner | unit_test |", "| FR-002 | Choice a \\| b works | owner | testing |");
    const badResult = runRequirements(dir, bad);
    assert.equal(badResult.code, 1);
    assert.match(badResult.out, /REQUIREMENTS\.md:4: FR-002 verification "testing" is not one of/);
    assert.match(badResult.out, /1 problem\(s\)/);
  });
});

test("set checks --commit and --base against the project's repository", () => {
  withTempDir((dir) => {
    const root = makeGitRepo(makeProject(path.join(dir, "repo")));
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "first");
    const head = git(root, "rev-parse", "--short", "HEAD");
    importSample(dir, root, [{ id: "C-1", title: "Commit", objective: "Commit." }]);
    const before = snapshot(root);
    const wrong = run(root, "set", "--root", root, "C-1", "done", "--commit", "deadbeefnotasha", "--result", "AC-001=pass:ok");
    assert.equal(wrong.code, 1);
    assert.match(wrong.out, /--commit deadbeefnotasha is not a commit of this repository/);
    assert.deepEqual(snapshot(root), before);
    assert.equal(run(root, "set", "--root", root, "C-1", "doing", "--base", head).code, 0);
    const done = run(root, "set", "--root", root, "C-1", "done", "--commit", head, "--result", "AC-001=pass:ok");
    assert.equal(done.code, 0, done.out);
    assert.equal(readTask(root, "C-1").tracking.done_commit, head);
  });
});
