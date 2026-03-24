import { spawnSync } from "node:child_process";
import * as assert from "node:assert/strict";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const journalModuleUrl = pathToFileURL(path.join(repoRoot, "middle/journal.ts")).href;
const worktreeModuleUrl = pathToFileURL(path.join(repoRoot, "middle/worktree.ts")).href;

test("task workspace bootstrap stays silent on stderr for fresh branches", () => {
  const script = [
    'import * as fs from "node:fs";',
    'import * as os from "node:os";',
    'import * as path from "node:path";',
    `import { initJournalRepo, createTaskBranch, taskBranch } from ${JSON.stringify(journalModuleUrl)};`,
    `import { createWorktree } from ${JSON.stringify(worktreeModuleUrl)};`,
    'const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "taskcore-worktree-noise-"));',
    'const repoPath = path.join(tmpDir, "journal");',
    'initJournalRepo(repoPath);',
    'createTaskBranch(repoPath, "1");',
    'createWorktree(repoPath, path.join(tmpDir, "journal-T1"), taskBranch("1"));',
  ].join("\n");

  const result = spawnSync(process.execPath, ["--import", "tsx", "-e", script], {
    cwd: repoRoot,
    encoding: "utf-8",
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(result.stderr.trim(), "");
});


test("createTaskBranch supports fleet-aware inline evidence paths", () => {
  const script = [
    'import { execFileSync } from "node:child_process";',
    'import * as fs from "node:fs";',
    'import * as os from "node:os";',
    'import * as path from "node:path";',
    `import { initJournalRepo, createTaskBranch } from ${JSON.stringify(journalModuleUrl)};`,
    'const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "taskcore-worktree-inline-"));',
    'const repoPath = path.join(tmpDir, "journal");',
    'initJournalRepo(repoPath);',
    'createTaskBranch(repoPath, "1", null, { fleetSlug: "ff-core", evidenceMode: "inline" });',
    'const branch = execFileSync("git", ["branch", "--show-current"], { cwd: repoPath, encoding: "utf-8" }).trim();',
    'if (branch !== "main") throw new Error(`unexpected current branch ${branch}`);',
    'const branches = execFileSync("git", ["branch", "--format=%(refname:short)"], { cwd: repoPath, encoding: "utf-8" });',
    'if (!branches.trim().split("\\n").includes("ff-core/T1")) throw new Error(`missing branch list entry: ${branches}`);',
    'const journalContent = execFileSync("git", ["show", "ff-core/T1:.taskcore/ff-core/T1/journal.md"], { cwd: repoPath, encoding: "utf-8" });',
    'if (!journalContent.includes("# T1 Journal")) throw new Error(`unexpected journal content: ${journalContent}`);',
  ].join("\n");

  const result = spawnSync(process.execPath, ["--import", "tsx", "-e", script], {
    cwd: repoRoot,
    encoding: "utf-8",
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("writeFailureSummary respects inline task evidence paths", () => {
  const script = [
    'import * as fs from "node:fs";',
    'import * as os from "node:os";',
    'import * as path from "node:path";',
    `import { initJournalRepo, createTaskBranch, writeFailureSummary, taskBranch } from ${JSON.stringify(journalModuleUrl)};`,
    `import { createWorktree } from ${JSON.stringify(worktreeModuleUrl)};`,
    'const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "taskcore-worktree-inline-failure-"));',
    'const repoPath = path.join(tmpDir, "journal");',
    'const worktreePath = path.join(tmpDir, "journal-T1");',
    'initJournalRepo(repoPath);',
    'createTaskBranch(repoPath, "1", null, { fleetSlug: "ff-core", evidenceMode: "inline" });',
    'createWorktree(repoPath, worktreePath, taskBranch("1", "ff-core"));',
    'writeFailureSummary(worktreePath, "1", { whatFailed: "demo failure", whatWasLearned: "inline mode must stay inline" });',
    'const inlineFailure = path.join(worktreePath, ".taskcore", "ff-core", "T1", "failure-summary.md");',
    'const externalFailure = path.join(worktreePath, "tasks", "T1", "failure-summary.md");',
    'if (!fs.existsSync(inlineFailure)) throw new Error(`missing inline failure summary ${inlineFailure}`);',
    'if (fs.existsSync(externalFailure)) throw new Error(`unexpected external failure summary ${externalFailure}`);',
  ].join("\n");

  const result = spawnSync(process.execPath, ["--import", "tsx", "-e", script], {
    cwd: repoRoot,
    encoding: "utf-8",
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("commitJournal keeps pre-staged unrelated files out of inline evidence commits", () => {
  const script = [
    'import { execFileSync } from "node:child_process";',
    'import * as fs from "node:fs";',
    'import * as os from "node:os";',
    'import * as path from "node:path";',
    `import { commitJournal, initJournalRepo, createTaskBranch, taskBranch } from ${JSON.stringify(journalModuleUrl)};`,
    `import { createWorktree } from ${JSON.stringify(worktreeModuleUrl)};`,
    'const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "taskcore-worktree-inline-staged-"));',
    'const repoPath = path.join(tmpDir, "journal");',
    'const worktreePath = path.join(tmpDir, "journal-T1");',
    'initJournalRepo(repoPath);',
    'createTaskBranch(repoPath, "1", null, { fleetSlug: "ff-core", evidenceMode: "inline" });',
    'createWorktree(repoPath, worktreePath, taskBranch("1", "ff-core"));',
    'const taskDir = path.join(worktreePath, ".taskcore", "ff-core", "T1");',
    'const journalFile = path.join(taskDir, "journal.md");',
    'const unrelatedFile = path.join(worktreePath, "unrelated.txt");',
    'fs.writeFileSync(unrelatedFile, "keep staged\\n", "utf-8");',
    'execFileSync("git", ["add", "unrelated.txt"], { cwd: worktreePath, stdio: "ignore" });',
    'fs.appendFileSync(journalFile, "\\ninline journal update\\n", "utf-8");',
    'commitJournal(worktreePath, "1", "journal update", [taskDir]);',
    'const committed = execFileSync("git", ["show", "--name-only", "--format=", "HEAD"], { cwd: worktreePath, encoding: "utf-8" }).trim().split("\\n").filter(Boolean);',
    'if (committed.includes("unrelated.txt")) throw new Error(`unexpected unrelated file in commit: ${committed.join(",")}`);',
    'if (!committed.includes(path.join(".taskcore", "ff-core", "T1", "journal.md"))) throw new Error(`journal.md missing from commit: ${committed.join(",")}`);',
    'const staged = execFileSync("git", ["diff", "--cached", "--name-only"], { cwd: worktreePath, encoding: "utf-8" }).trim().split("\\n").filter(Boolean);',
    'if (!staged.includes("unrelated.txt")) throw new Error(`unrelated file should stay staged: ${staged.join(",")}`);',
  ].join("\n");

  const result = spawnSync(process.execPath, ["--import", "tsx", "-e", script], {
    cwd: repoRoot,
    encoding: "utf-8",
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("createWorktree falls back to repo HEAD when start point is missing", () => {
  const script = [
    'import { execFileSync } from "node:child_process";',
    'import * as fs from "node:fs";',
    'import * as os from "node:os";',
    'import * as path from "node:path";',
    `import { createWorktree } from ${JSON.stringify(worktreeModuleUrl)};`,
    'const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "taskcore-worktree-fallback-"));',
    'const repoPath = path.join(tmpDir, "repo");',
    'fs.mkdirSync(repoPath, { recursive: true });',
    'execFileSync("git", ["init", "--initial-branch=main"], { cwd: repoPath, stdio: "ignore" });',
    'execFileSync("git", ["config", "user.name", "Taskcore Tests"], { cwd: repoPath, stdio: "ignore" });',
    'execFileSync("git", ["config", "user.email", "taskcore-tests@example.com"], { cwd: repoPath, stdio: "ignore" });',
    'fs.writeFileSync(path.join(repoPath, "README.md"), "# test\\n", "utf-8");',
    'execFileSync("git", ["add", "README.md"], { cwd: repoPath, stdio: "ignore" });',
    'execFileSync("git", ["commit", "-m", "init"], { cwd: repoPath, stdio: "ignore" });',
    'const worktreePath = path.join(tmpDir, "code-T1");',
    'createWorktree(repoPath, worktreePath, "task/T1", "missing-base");',
    'const branch = execFileSync("git", ["branch", "--show-current"], { cwd: worktreePath, encoding: "utf-8" }).trim();',
    'if (branch !== "task/T1") throw new Error(`unexpected branch ${branch}`);',
    'if (!fs.existsSync(path.join(worktreePath, "README.md"))) throw new Error("README.md missing from fallback worktree");',
  ].join("\n");

  const result = spawnSync(process.execPath, ["--import", "tsx", "-e", script], {
    cwd: repoRoot,
    encoding: "utf-8",
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
});
