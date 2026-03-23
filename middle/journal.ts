import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import type { StateRef } from "../core/types.js";

const TASK_ARTIFACTS_DIR = ".task";

export function taskArtifactDir(taskId: string): string {
  return path.join(TASK_ARTIFACTS_DIR, `T${taskId}`);
}

function taskArtifactGitDir(taskId: string): string {
  return path.posix.join(TASK_ARTIFACTS_DIR, `T${taskId}`);
}

function legacyTaskDir(taskId: string): string {
  return path.join("tasks", `T${taskId}`);
}

function legacyTaskGitDir(taskId: string): string {
  return path.posix.join("tasks", `T${taskId}`);
}

function journalCandidates(taskId: string): string[] {
  return [
    path.posix.join(taskArtifactGitDir(taskId), "journal.md"),
    path.posix.join(legacyTaskGitDir(taskId), "journal.md"),
  ];
}

function failureSummaryCandidates(taskId: string): string[] {
  return [
    path.posix.join(taskArtifactGitDir(taskId), "failure-summary.md"),
    path.posix.join(legacyTaskGitDir(taskId), "failure-summary.md"),
  ];
}

function existingTaskDir(worktreePath: string, taskId: string): string | null {
  const candidates = [taskArtifactDir(taskId), legacyTaskDir(taskId)];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(worktreePath, candidate))) {
      return candidate;
    }
  }
  return null;
}

function gitShowFirst(repoPath: string, branch: string, candidates: string[]): string | null {
  for (const candidate of candidates) {
    try {
      return git(repoPath, ["show", `${branch}:${candidate}`]);
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Legacy journal repo bootstrap (kept for backward compatibility)
// ---------------------------------------------------------------------------

/**
 * Initialize the legacy journal git repo. Idempotent.
 */
export function initJournalRepo(repoPath: string): void {
  ensureDir(repoPath);

  const gitDir = path.join(repoPath, ".git");
  if (fs.existsSync(gitDir)) return;

  git(repoPath, ["init", "--initial-branch=main"]);
  git(repoPath, ["config", "user.email", "taskcore@localhost"]);
  git(repoPath, ["config", "user.name", "taskcore"]);

  const readme = path.join(repoPath, "README.md");
  writeFile(readme, "# Taskcore Journal\n\nLegacy fallback repo for repo-less tasks.\n");
  git(repoPath, ["add", "README.md"]);
  git(repoPath, ["commit", "-m", "init journal repo"]);
}

/**
 * Create a legacy branch `task/T{id}` with `tasks/T{id}/journal.md`.
 * This is only used for repo-less backward-compatibility flows.
 */
export function createTaskBranch(
  repoPath: string,
  taskId: string,
  parentTaskId?: string | null,
): void {
  const branch = taskBranch(taskId);
  if (branchExists(repoPath, branch)) return;

  const startPoint = parentTaskId ? taskBranch(parentTaskId) : "main";
  const base = branchExists(repoPath, startPoint) ? startPoint : "main";

  git(repoPath, ["checkout", "-b", branch, base]);

  const taskDir = path.join(repoPath, legacyTaskDir(taskId));
  ensureDir(taskDir);
  writeFile(path.join(taskDir, "journal.md"), `# T${taskId} Journal\n`);
  git(repoPath, ["add", "."]);
  git(repoPath, ["commit", "-m", `T${taskId}: init journal`]);
  git(repoPath, ["checkout", "main"]);
}

/**
 * Stage and commit only the task's artifact directory.
 */
export function commitJournal(
  worktreePath: string,
  taskId: string,
  message: string,
): void {
  const relativeDir = existingTaskDir(worktreePath, taskId) ?? taskArtifactDir(taskId);
  const status = git(worktreePath, ["status", "--porcelain", "--", relativeDir]);
  if (!status.trim()) return;

  git(worktreePath, ["add", "--", relativeDir]);
  git(worktreePath, ["commit", "-m", `T${taskId}: ${message}`]);
}

/**
 * Write a failure summary file and commit it.
 */
export function writeFailureSummary(
  worktreePath: string,
  taskId: string,
  summary: { whatFailed: string; whatWasLearned: string },
): void {
  const taskDirRelative = existingTaskDir(worktreePath, taskId) ?? taskArtifactDir(taskId);
  const taskDir = path.join(worktreePath, taskDirRelative);
  ensureDir(taskDir);

  const content = [
    `# Failure Summary - T${taskId}`,
    "",
    "## What Failed",
    summary.whatFailed,
    "",
    "## What Was Learned",
    summary.whatWasLearned,
    "",
    `_Recorded: ${new Date().toISOString()}_`,
    "",
  ].join("\n");

  writeFile(path.join(taskDir, "failure-summary.md"), content);
  commitJournal(worktreePath, taskId, "failure summary");
}

/**
 * Merge task branch into parent branch (or main). Fast-forward when possible.
 */
export function mergeTaskBranch(
  repoPath: string,
  taskId: string,
  parentTaskId?: string | null,
): void {
  const branch = taskBranch(taskId);
  if (!branchExists(repoPath, branch)) return;

  const target = parentTaskId && branchExists(repoPath, taskBranch(parentTaskId))
    ? taskBranch(parentTaskId)
    : "main";

  const current = git(repoPath, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  git(repoPath, ["checkout", target]);

  try {
    git(repoPath, ["merge", "--ff", branch, "-m", `Merge T${taskId}`]);
  } catch {
    try {
      git(repoPath, ["merge", "--no-ff", branch, "-m", `Merge T${taskId}`]);
    } catch {
      try {
        git(repoPath, ["merge", "--abort"]);
      } catch {
        // Already clean.
      }
      console.warn(`[journal] Could not merge ${branch} into ${target}`);
    }
  }

  if (current !== target) {
    try {
      git(repoPath, ["checkout", current]);
    } catch {
      // Best effort.
    }
  }
}

/**
 * Read journal.md from a task's branch, preferring `.task/T{id}` but falling
 * back to the legacy `tasks/T{id}` layout for older branches.
 */
export function getJournalContent(
  repoPath: string,
  taskId: string,
): string | null {
  const branch = taskBranch(taskId);
  if (!branchExists(repoPath, branch)) return null;
  return gitShowFirst(repoPath, branch, journalCandidates(taskId));
}

/**
 * Collect failure summaries from unmerged sibling task branches.
 */
export function getFailureSummaries(
  repoPath: string,
  taskId: string,
): Array<{ taskId: string; content: string }> {
  const results: Array<{ taskId: string; content: string }> = [];

  try {
    const branchOutput = git(repoPath, ["branch", "--list", "task/T*", "--format=%(refname:short)"]);
    const branches = branchOutput.trim().split("\n").filter(Boolean);

    for (const branch of branches) {
      const match = branch.match(/^task\/T(\d+)$/);
      if (!match) continue;
      const branchTaskId = match[1]!;
      if (branchTaskId === taskId) continue;

      try {
        git(repoPath, ["merge-base", "--is-ancestor", branch, "main"]);
        continue;
      } catch {
        // Not merged.
      }

      const content = gitShowFirst(repoPath, branch, failureSummaryCandidates(branchTaskId));
      if (content && content.trim()) {
        results.push({ taskId: branchTaskId, content });
      }
    }
  } catch {
    // Ignore missing branches / git errors.
  }

  return results;
}

/**
 * Get the current commit hash and parent for a branch -> StateRef.
 */
export function getBranchRef(
  repoPath: string,
  branch: string,
): StateRef | null {
  if (!branchExists(repoPath, branch)) return null;

  try {
    const commit = git(repoPath, ["rev-parse", branch]).trim();
    let parentCommit: string;
    try {
      parentCommit = git(repoPath, ["rev-parse", `${branch}^`]).trim();
    } catch {
      parentCommit = commit;
    }
    return { branch, commit, parentCommit };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function taskBranch(taskId: string): string {
  return `task/T${taskId}`;
}

function branchExists(repoPath: string, branch: string): boolean {
  try {
    git(repoPath, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf-8",
    timeout: 10_000,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
    },
  });
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function writeFile(target: string, content: string): void {
  ensureDir(path.dirname(target));
  fs.writeFileSync(target, content, "utf-8");
}
