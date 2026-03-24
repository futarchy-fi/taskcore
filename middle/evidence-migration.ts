import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { parseTaskBranch, taskBranch, taskEvidenceDir } from "./taskspace.js";

export interface InlineEvidenceMigrationOptions {
  codeRepoPath: string;
  journalRepoPath: string;
  fleetSlug?: string;
  taskIds?: string[];
  apply?: boolean;
}

export interface InlineEvidenceMigrationReport {
  fleetSlug: string;
  taskId: string;
  branch: string;
  sourcePath: string;
  targetPath: string;
  status: "migrated" | "noop" | "dry_run" | "skipped_missing_branch" | "skipped_branch_in_use" | "skipped_no_source";
  migratedFiles: number;
  commit?: string;
  reason?: string;
}

export function migrateInlineEvidence(
  options: InlineEvidenceMigrationOptions,
): InlineEvidenceMigrationReport[] {
  const reports: InlineEvidenceMigrationReport[] = [];
  const candidates = collectMigrationCandidates(options.journalRepoPath, options.fleetSlug, options.taskIds);
  const checkedOutBranches = getCheckedOutBranches(options.codeRepoPath);

  for (const candidate of candidates) {
    const branch = taskBranch(candidate.taskId, candidate.fleetSlug);
    const sourcePath = taskEvidenceDir(candidate.taskId, candidate.fleetSlug, "external");
    const targetPath = taskEvidenceDir(candidate.taskId, candidate.fleetSlug, "inline");
    const files = listBranchFiles(options.journalRepoPath, branch, sourcePath);

    if (files.length === 0) {
      reports.push({
        ...candidate,
        branch,
        sourcePath,
        targetPath,
        status: "skipped_no_source",
        migratedFiles: 0,
        reason: `No committed evidence found at ${sourcePath}`,
      });
      continue;
    }

    if (!branchExists(options.codeRepoPath, branch)) {
      reports.push({
        ...candidate,
        branch,
        sourcePath,
        targetPath,
        status: "skipped_missing_branch",
        migratedFiles: 0,
        reason: `Missing code branch ${branch}`,
      });
      continue;
    }

    if (checkedOutBranches.has(branch)) {
      reports.push({
        ...candidate,
        branch,
        sourcePath,
        targetPath,
        status: "skipped_branch_in_use",
        migratedFiles: 0,
        reason: `Code branch ${branch} is checked out in another worktree`,
      });
      continue;
    }

    if (!options.apply) {
      reports.push({
        ...candidate,
        branch,
        sourcePath,
        targetPath,
        status: "dry_run",
        migratedFiles: files.length,
      });
      continue;
    }

    const migrated = applyMigration(options.codeRepoPath, options.journalRepoPath, branch, files, sourcePath, targetPath, candidate.taskId);
    reports.push({
      ...candidate,
      branch,
      sourcePath,
      targetPath,
      status: migrated.changedFiles > 0 ? "migrated" : "noop",
      migratedFiles: migrated.changedFiles,
      ...(migrated.commit ? { commit: migrated.commit } : {}),
    });
  }

  return reports;
}

function collectMigrationCandidates(
  journalRepoPath: string,
  fleetSlug?: string,
  taskIds?: string[],
): Array<{ fleetSlug: string; taskId: string }> {
  if (taskIds && taskIds.length > 0) {
    const normalizedFleet = fleetSlug?.trim() || "task";
    return taskIds.map((taskId) => ({ fleetSlug: normalizedFleet, taskId }));
  }

  const pattern = fleetSlug ? `${fleetSlug}/T*` : "*/T*";
  const output = git(journalRepoPath, ["branch", "--list", pattern, "--format=%(refname:short)"]);
  return output
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((branch) => parseTaskBranch(branch))
    .filter((parsed): parsed is { fleetSlug: string; taskId: string } => parsed !== null);
}

function applyMigration(
  codeRepoPath: string,
  journalRepoPath: string,
  branch: string,
  files: string[],
  sourceRoot: string,
  targetRoot: string,
  taskId: string,
): { changedFiles: number; commit?: string } {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "taskcore-inline-migrate-"));
  try {
    git(codeRepoPath, ["worktree", "add", tempDir, branch]);
    let changedFiles = 0;

    for (const file of files) {
      const relative = path.relative(sourceRoot, file);
      const target = path.join(tempDir, targetRoot, relative);
      const nextContent = gitBuffer(journalRepoPath, ["show", `${branch}:${file}`]);
      const currentContent = fs.existsSync(target) ? fs.readFileSync(target) : null;

      if (currentContent && currentContent.equals(nextContent)) {
        continue;
      }

      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, nextContent);
      changedFiles += 1;
    }

    if (changedFiles === 0) {
      return { changedFiles: 0 };
    }

    git(tempDir, ["add", "--", targetRoot]);
    git(tempDir, ["commit", "-m", `T${taskId}: migrate inline evidence`]);
    return {
      changedFiles,
      commit: git(codeRepoPath, ["rev-parse", branch]).trim(),
    };
  } finally {
    try {
      git(codeRepoPath, ["worktree", "remove", "--force", tempDir]);
    } catch {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

function listBranchFiles(repoPath: string, branch: string, root: string): string[] {
  try {
    const output = git(repoPath, ["ls-tree", "-r", "--name-only", branch, "--", root]);
    return output.trim().split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

function getCheckedOutBranches(repoPath: string): Set<string> {
  const output = git(repoPath, ["worktree", "list", "--porcelain"]);
  const branches = new Set<string>();
  for (const line of output.split("\n")) {
    if (!line.startsWith("branch ")) continue;
    const ref = line.slice("branch ".length).trim();
    if (ref.startsWith("refs/heads/")) branches.add(ref.slice("refs/heads/".length));
  }
  return branches;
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
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
    },
  });
}

function gitBuffer(cwd: string, args: string[]): Buffer {
  return execFileSync("git", args, {
    cwd,
    encoding: "buffer",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
    },
  });
}
