// Tests for core/scripts/tasks.mjs (single-project task tracking in .agents/project/). Run:
// node --test "tests/core/tasks.test.mjs"
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { migrateTask } from "../../core/scripts/tasks.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TOOL = path.join(REPO, "core", "scripts", "tasks.mjs");
const TEMPLATE_JSONC = path.join(REPO, "core", "project", "task-template.jsonc");
const TEMP_BASE = path.join(process.env.TEMP ?? os.tmpdir(), "claude");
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
    writeJsonFile(path.join(folder, "tasks", `${row.id}.json`), downgradeTo20(task, "10.0.403"));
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
    assert.equal(task.schema_version, "2.1");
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
    const doneRun = run(root, "set", "--root", root, "DM-003", "done", "--commit", "2222222");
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

// ---------- schema 2.0 -> 2.1 ----------

test("2.0 task files are read and written back as 2.1", () => {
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
    assert.equal(migrated.schema_version, "2.1");
    assert.deepEqual(migrated.context.stack, [{ name: "node", version: null }]);
    assert.deepEqual(migrated.context.runtime_versions, { sdk: "10.0.403" });
    assert.deepEqual(Object.keys(migrated.context), Object.keys(current.context));
    assert.equal(run(root, "check", "--root", root).code, 0);
  });
});

test("migrateTask maps the 2.0 fields and leaves 2.1 tasks alone", () => {
  const legacy = {
    schema_version: "2.0",
    task_id: "X-1",
    context: { repository_root: ".", target_projects: ["."], target_frameworks: ["net8.0"], sdk_version: null, background: "b" },
  };
  const migrated = migrateTask(legacy);
  assert.equal(migrated.schema_version, "2.1");
  assert.deepEqual(Object.keys(migrated.context), ["repository_root", "target_projects", "stack", "runtime_versions", "background"]);
  assert.deepEqual(migrated.context.stack, [{ name: "net8.0", version: null }]);
  assert.deepEqual(migrated.context.runtime_versions, {});
  assert.equal(legacy.schema_version, "2.0");
  const current = { schema_version: "2.1", context: { stack: [] } };
  assert.equal(migrateTask(current), current);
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
    assert.equal(run(root, "set", "--root", root, "DM-003", "done", "--note", "dropped: replaced by DM-004").code, 0);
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

  const sourceTasks = fs.readdirSync(path.join(source, "tasks")).filter((name) => name !== "index.json");
  for (const name of sourceTasks) {
    const task = readJsonFile(projectFile(root, "tasks", name));
    assert.equal(task.schema_version, "2.1", name);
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

test("template writes the strict JSON form of the 2.1 template", () => {
  withTempDir((dir) => {
    const written = run(dir, "template", "--root", dir);
    assert.equal(written.code, 0, written.out);
    const template = readJsonFile(projectFile(dir, "task-template.json"));
    assert.equal(template.schema_version, "2.1");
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
