import * as assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, test } from "node:test";
import { resolveCommitEvidence } from "../cli/task.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (!dir) continue;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  delete process.env.TASKCORE_AGENT_ID;
});

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-cli-test-"));
  tempDirs.push(dir);
  return dir;
}

function writeTaskContext(worktreePath: string, codeWorktree: string | null): void {
  const taskDir = path.join(worktreePath, ".task", "T1");
  fs.mkdirSync(taskDir, { recursive: true });
  const context = {
    taskId: "1",
    phase: "execution",
    fenceToken: 1,
    sessionId: "session-1",
    journalPath: `${taskDir}${path.sep}`,
    codeWorktree,
    claimedAt: Date.now(),
    reviewNotes: [],
  };
  const journalPath = path.join(taskDir, "journal.md");
  if (!fs.existsSync(journalPath)) {
    fs.writeFileSync(journalPath, "# T1 Journal\n\nNotes\n", "utf-8");
  }
  fs.writeFileSync(path.join(worktreePath, ".task", "context.json"), JSON.stringify(context, null, 2) + "\n", "utf-8");
}

function initRepoWithTaskBranch(repoPath: string, emptyJournal = false): { head: string; parent: string } {
  fs.mkdirSync(repoPath, { recursive: true });
  execFileSync("git", ["init", "--initial-branch=main"], { cwd: repoPath, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Taskcore Tests"], { cwd: repoPath, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "taskcore-tests@example.com"], { cwd: repoPath, stdio: "ignore" });
  fs.writeFileSync(path.join(repoPath, "README.md"), "# test\n", "utf-8");
  execFileSync("git", ["add", "README.md"], { cwd: repoPath, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: repoPath, stdio: "ignore" });
  execFileSync("git", ["checkout", "-b", "task/T1"], { cwd: repoPath, stdio: "ignore" });

  const taskDir = path.join(repoPath, ".task", "T1");
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(path.join(taskDir, "journal.md"), emptyJournal ? "# T1 Journal\n" : "# T1 Journal\n\nImplemented the change.\n", "utf-8");
  fs.writeFileSync(path.join(repoPath, "work.txt"), "task work\n", "utf-8");
  execFileSync("git", ["add", ".task/T1/journal.md", "work.txt"], { cwd: repoPath, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "task work"], { cwd: repoPath, stdio: "ignore" });

  return {
    head: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoPath, encoding: "utf-8" }).trim(),
    parent: execFileSync("git", ["rev-parse", "HEAD^"], { cwd: repoPath, encoding: "utf-8" }).trim(),
  };
}

function withCwd<T>(cwd: string, fn: () => T): T {
  const prev = process.cwd();
  process.chdir(cwd);
  try {
    return fn();
  } finally {
    process.chdir(prev);
  }
}

function captureStderr<T>(fn: () => T): { result: T; stderr: string } {
  const chunks: string[] = [];
  const original = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array) => {
    chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf-8"));
    return true;
  }) as typeof process.stderr.write;

  try {
    return { result: fn(), stderr: chunks.join("") };
  } finally {
    process.stderr.write = original;
  }
}

test("resolveCommitEvidence refuses submit outside a git worktree", () => {
  const worktreePath = makeTempDir();
  writeTaskContext(worktreePath, worktreePath);
  process.env.TASKCORE_AGENT_ID = "codex.41";

  let thrown: unknown;
  try {
    withCwd(worktreePath, () => resolveCommitEvidence("1", {}, "submit"));
  } catch (err) {
    thrown = err;
  }

  assert.ok(thrown instanceof Error);
  assert.match(thrown.message, /Cannot submit without commit evidence/);
});

test("resolveCommitEvidence auto-detects stateRef and reports preflight warnings", () => {
  const repoPath = makeTempDir();
  const refs = initRepoWithTaskBranch(repoPath, true);
  writeTaskContext(repoPath, repoPath);
  process.env.TASKCORE_AGENT_ID = "codex.41";

  const { result, stderr } = captureStderr(() => withCwd(repoPath, () => resolveCommitEvidence("1", {}, "submit")));

  assert.deepEqual(result, {
    stateRef: {
      branch: "task/T1",
      commit: refs.head,
      parentCommit: refs.parent,
    },
  });
  assert.match(stderr, /Journal file is empty/);
  assert.match(stderr, /no upstream configured/);
});

test("resolveCommitEvidence supports --no-commit and warns for audits", () => {
  const worktreePath = makeTempDir();
  writeTaskContext(worktreePath, null);
  process.env.TASKCORE_AGENT_ID = "codex.41";

  const { result, stderr } = captureStderr(() => withCwd(worktreePath, () => resolveCommitEvidence("1", { "no-commit": true }, "submit")));

  assert.deepEqual(result, { noCommitEvidence: true });
  assert.match(stderr, /flagged in audits/);
});


test("resolveCommitEvidence uses a branch that actually contains an explicit commit", () => {
  const repoPath = makeTempDir();
  const refs = initRepoWithTaskBranch(repoPath);
  execFileSync("git", ["checkout", "main"], { cwd: repoPath, stdio: "ignore" });
  writeTaskContext(repoPath, repoPath);
  process.env.TASKCORE_AGENT_ID = "codex.41";

  const { result } = captureStderr(() => withCwd(repoPath, () => resolveCommitEvidence("1", { commit: refs.head }, "submit")));

  assert.deepEqual(result, {
    stateRef: {
      branch: "task/T1",
      commit: refs.head,
      parentCommit: refs.parent,
    },
  });
});
