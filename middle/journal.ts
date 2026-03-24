import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import type { StateRef } from "../core/types.js";
import type { EvidenceMode } from "./config.js";
import {
  parseTaskBranch,
  taskBranch,
  taskBranchPattern,
  taskEvidenceDir,
  taskFailureSummaryFile,
  taskJournalFile,
} from "./taskspace.js";
import type { TaskEvidenceStore } from "./taskspace.js";

// ---------------------------------------------------------------------------
// Journal repo — one branch per task, failure summaries as files
// ---------------------------------------------------------------------------

interface TaskSpaceOptions {
  fleetSlug?: string;
  evidenceMode?: EvidenceMode;
  baseBranch?: string;
}

/**
 * Initialize the journal git repo. Idempotent — no-op if already initialized.
 */
export function initJournalRepo(repoPath: string): void {
  ensureDir(repoPath);

  const gitDir = path.join(repoPath, ".git");
  if (fs.existsSync(gitDir)) return;

  git(repoPath, ["init", "--initial-branch=main"]);
  git(repoPath, ["config", "user.email", "taskcore@localhost"]);
  git(repoPath, ["config", "user.name", "taskcore"]);

  const readme = path.join(repoPath, "README.md");
  writeFile(readme, "# Taskcore Journal\n\nOne branch per task.\n");
  git(repoPath, ["add", "README.md"]);
  git(repoPath, ["commit", "-m", "init journal repo"]);
}

/**
 * Create a fleet-namespaced branch for the task with an initial evidence directory.
 * If parentTaskId is given, branch from the parent task branch; otherwise from main.
 */
export function createTaskBranch(
  repoPath: string,
  taskId: string,
  parentTaskId?: string | null,
  options: TaskSpaceOptions = {},
): void {
  const fleetSlug = options.fleetSlug ?? "task";
  const evidenceMode = options.evidenceMode ?? "external";
  const branch = taskBranch(taskId, fleetSlug);

  if (branchExists(repoPath, branch)) return;

  const startPoint = parentTaskId
    ? taskBranch(parentTaskId, fleetSlug)
    : options.baseBranch ?? "main";

  const base = branchExists(repoPath, startPoint) ? startPoint : "main";

  git(repoPath, ["checkout", "-b", branch, base]);

  const taskDir = path.join(repoPath, taskEvidenceDir(taskId, fleetSlug, evidenceMode));
  ensureDir(taskDir);
  writeFile(path.join(taskDir, "journal.md"), `# T${taskId} Journal\n`);
  const gitTaskDir = toGitPath(repoPath, taskDir);
  git(repoPath, ["add", "--", gitTaskDir]);
  git(repoPath, commitArgs(`T${taskId}: init journal`, [gitTaskDir]));

  git(repoPath, ["checkout", "main"]);
}

/**
 * Stage and commit all changes in the task's journal directory.
 */
export function commitJournal(
  worktreePath: string,
  taskId: string,
  message: string,
  paths?: string[],
): void {
  const gitPaths = toGitPaths(worktreePath, paths);
  const statusArgs = ["status", "--porcelain"];
  if (gitPaths.length > 0) statusArgs.push("--", ...gitPaths);
  const status = git(worktreePath, statusArgs);
  if (!status.trim()) return;

  const addArgs = ["add"];
  if (gitPaths.length > 0) {
    addArgs.push("--", ...gitPaths);
  } else {
    addArgs.push(".");
  }
  git(worktreePath, addArgs);
  git(worktreePath, commitArgs(`T${taskId}: ${message}`, gitPaths));
}

/**
 * Write a failure summary file and commit it.
 */
export function writeFailureSummary(
  worktreePath: string,
  taskId: string,
  summary: { whatFailed: string; whatWasLearned: string },
  options: TaskSpaceOptions = {},
): void {
  const currentBranch = git(worktreePath, ["branch", "--show-current"]).trim();
  const parsed = parseTaskBranch(currentBranch);
  const fleetSlug = options.fleetSlug ?? parsed?.fleetSlug ?? "task";
  const evidenceMode = options.evidenceMode ?? inferWorktreeEvidenceMode(worktreePath, taskId, fleetSlug);
  const taskDir = path.join(worktreePath, taskEvidenceDir(taskId, fleetSlug, evidenceMode));
  ensureDir(taskDir);

  const content = [
    `# Failure Summary — T${taskId}`,
    "",
    `## What Failed`,
    summary.whatFailed,
    "",
    `## What Was Learned`,
    summary.whatWasLearned,
    "",
    `_Recorded: ${new Date().toISOString()}_`,
    "",
  ].join("\n");

  writeFile(path.join(taskDir, "failure-summary.md"), content);
  commitJournal(worktreePath, taskId, "failure summary", [taskDir]);
}

/**
 * Merge task branch into parent branch (or main). Fast-forward when possible.
 */
export function mergeTaskBranch(
  repoPath: string,
  taskId: string,
  parentTaskId?: string | null,
  options: TaskSpaceOptions = {},
): void {
  const fleetSlug = options.fleetSlug ?? "task";
  const branch = taskBranch(taskId, fleetSlug);
  if (!branchExists(repoPath, branch)) return;

  const target = parentTaskId && branchExists(repoPath, taskBranch(parentTaskId, fleetSlug))
    ? taskBranch(parentTaskId, fleetSlug)
    : "main";

  const current = git(repoPath, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  git(repoPath, ["checkout", target]);

  try {
    git(repoPath, ["merge", "--ff", branch, "-m", `Merge T${taskId}`]);
  } catch {
    try {
      git(repoPath, ["merge", "--no-ff", branch, "-m", `Merge T${taskId}`]);
    } catch {
      try { git(repoPath, ["merge", "--abort"]); } catch { /* already clean */ }
      console.warn(`[journal] Could not merge ${branch} into ${target}`);
    }
  }

  if (current !== target) {
    try { git(repoPath, ["checkout", current]); } catch { /* best effort */ }
  }
}

/**
 * Read journal.md content from a task's branch via git show (no checkout needed).
 */
export function getJournalContent(
  repoPath: string,
  taskId: string,
  options: TaskSpaceOptions = {},
): string | null {
  const fleetSlug = options.fleetSlug ?? "task";
  const evidenceMode = options.evidenceMode ?? "external";
  const branch = taskBranch(taskId, fleetSlug);
  if (!branchExists(repoPath, branch)) return null;

  try {
    return git(repoPath, ["show", `${branch}:${taskJournalFile(taskId, fleetSlug, evidenceMode)}`]);
  } catch {
    return null;
  }
}

/**
 * Collect failure summaries from unmerged sibling task branches.
 */
export function getFailureSummaries(
  repoPath: string,
  taskId: string,
  options: TaskSpaceOptions = {},
): Array<{ taskId: string; content: string }> {
  const results: Array<{ taskId: string; content: string }> = [];
  const fleetSlug = options.fleetSlug ?? "task";
  const evidenceMode = options.evidenceMode ?? "external";

  try {
    const branchOutput = git(repoPath, ["branch", "--list", taskBranchPattern(fleetSlug), "--format=%(refname:short)"]);
    const branches = branchOutput.trim().split("\n").filter(Boolean);

    for (const branch of branches) {
      const parsed = parseTaskBranch(branch);
      if (!parsed || parsed.taskId === taskId) continue;

      try {
        git(repoPath, ["merge-base", "--is-ancestor", branch, "main"]);
        continue;
      } catch {
        // Not merged — read failure summary
      }

      try {
        const content = git(repoPath, [
          "show",
          `${branch}:${taskFailureSummaryFile(parsed.taskId, parsed.fleetSlug, evidenceMode)}`,
        ]);
        if (content.trim()) {
          results.push({ taskId: parsed.taskId, content });
        }
      } catch {
        // No failure summary on this branch
      }
    }
  } catch {
    // No branches or other git error
  }

  return results;
}

/**
 * Get the current commit hash and parent for a branch → StateRef.
 */
export function getJournalContentFromStores(
  taskId: string,
  stores: TaskEvidenceStore[],
): string | null {
  for (const store of stores) {
    const content = getJournalContent(store.repoPath, taskId, store);
    if (content !== null) return content;
  }
  return null;
}

export function getFailureSummariesFromStores(
  taskId: string,
  stores: TaskEvidenceStore[],
): Array<{ taskId: string; content: string }> {
  const seen = new Set<string>();
  const results: Array<{ taskId: string; content: string }> = [];

  for (const store of stores) {
    for (const entry of getFailureSummaries(store.repoPath, taskId, store)) {
      if (seen.has(entry.taskId)) continue;
      seen.add(entry.taskId);
      results.push(entry);
    }
  }

  return results;
}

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

export { taskBranch } from "./taskspace.js";

function inferWorktreeEvidenceMode(
  worktreePath: string,
  taskId: string,
  fleetSlug: string,
): EvidenceMode {
  const inlineJournal = path.join(worktreePath, taskJournalFile(taskId, fleetSlug, "inline"));
  const externalJournal = path.join(worktreePath, taskJournalFile(taskId, fleetSlug, "external"));

  if (fs.existsSync(inlineJournal) && !fs.existsSync(externalJournal)) return "inline";
  if (fs.existsSync(externalJournal) && !fs.existsSync(inlineJournal)) return "external";

  const inlineDir = path.join(worktreePath, taskEvidenceDir(taskId, fleetSlug, "inline"));
  const externalDir = path.join(worktreePath, taskEvidenceDir(taskId, fleetSlug, "external"));
  if (fs.existsSync(inlineDir) && !fs.existsSync(externalDir)) return "inline";

  return "external";
}

function toGitPaths(cwd: string, paths?: string[]): string[] {
  if (!paths || paths.length === 0) return [];
  return paths
    .map((entry) => toGitPath(cwd, entry))
    .filter((entry) => entry.length > 0);
}

function toGitPath(cwd: string, entry: string): string {
  if (!path.isAbsolute(entry)) return entry;
  const relative = path.relative(cwd, entry);
  return relative || ".";
}

function commitArgs(message: string, gitPaths: string[]): string[] {
  if (gitPaths.length === 0) return ["commit", "-m", message];
  return ["commit", "-m", message, "--only", "--", ...gitPaths];
}

function branchExists(repoPath: string, branch: string): boolean {
  try {
    git(repoPath, ["rev-parse", "--verify", `refs/heads/${branch}`]);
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

function writeFile(filePath: string, content: string): void {
  fs.writeFileSync(filePath, content);
}
