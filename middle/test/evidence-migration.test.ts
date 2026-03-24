import { execFileSync } from "node:child_process";
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, test } from "node:test";

import { migrateInlineEvidence } from "../evidence-migration.js";
import { createTaskBranch, initJournalRepo } from "../journal.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (!dir) continue;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("migrateInlineEvidence copies legacy external evidence into fleet-namespaced inline paths", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "taskcore-inline-migrate-"));
  tempDirs.push(tmpDir);

  const codeRepoPath = path.join(tmpDir, "code");
  const journalRepoPath = path.join(tmpDir, "journal");
  initRepo(codeRepoPath);
  initJournalRepo(journalRepoPath);

  seedCodeBranch(codeRepoPath, "ff-core/T1");
  seedCodeBranch(codeRepoPath, "ff-research/T1");
  seedJournalBranch(journalRepoPath, "1", "ff-core", "core fleet evidence\n");
  seedJournalBranch(journalRepoPath, "1", "ff-research", "research fleet evidence\n");

  const dryRun = migrateInlineEvidence({
    codeRepoPath,
    journalRepoPath,
  });
  assert.equal(dryRun.length, 2);
  assert.equal(dryRun.every((entry) => entry.status === "dry_run"), true);

  const applied = migrateInlineEvidence({
    codeRepoPath,
    journalRepoPath,
    apply: true,
  });
  assert.equal(applied.length, 2);
  assert.equal(applied.every((entry) => entry.status === "migrated"), true);

  const coreJournal = execFileSync(
    "git",
    ["show", "ff-core/T1:.taskcore/ff-core/T1/journal.md"],
    { cwd: codeRepoPath, encoding: "utf-8" },
  );
  const researchJournal = execFileSync(
    "git",
    ["show", "ff-research/T1:.taskcore/ff-research/T1/journal.md"],
    { cwd: codeRepoPath, encoding: "utf-8" },
  );

  assert.match(coreJournal, /core fleet evidence/);
  assert.match(researchJournal, /research fleet evidence/);
  assert.doesNotMatch(coreJournal, /research fleet evidence/);
  assert.doesNotMatch(researchJournal, /core fleet evidence/);
});

function initRepo(repoPath: string): void {
  fs.mkdirSync(repoPath, { recursive: true });
  execFileSync("git", ["init", "--initial-branch=main"], { cwd: repoPath, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Taskcore Tests"], { cwd: repoPath, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "taskcore-tests@example.com"], { cwd: repoPath, stdio: "ignore" });
  fs.writeFileSync(path.join(repoPath, "README.md"), "# test\n", "utf-8");
  execFileSync("git", ["add", "README.md"], { cwd: repoPath, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: repoPath, stdio: "ignore" });
}

function seedCodeBranch(repoPath: string, branch: string): void {
  execFileSync("git", ["checkout", "-b", branch], { cwd: repoPath, stdio: "ignore" });
  const safeName = branch.replace(/[\\/]/g, "-");
  fs.writeFileSync(path.join(repoPath, `${safeName}.txt`), `${branch}\n`, "utf-8");
  execFileSync("git", ["add", "."], { cwd: repoPath, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", `seed ${branch}`], { cwd: repoPath, stdio: "ignore" });
  execFileSync("git", ["checkout", "main"], { cwd: repoPath, stdio: "ignore" });
}

function seedJournalBranch(repoPath: string, taskId: string, fleetSlug: string, journalLine: string): void {
  createTaskBranch(repoPath, taskId, null, { fleetSlug, evidenceMode: "external" });
  execFileSync("git", ["checkout", `${fleetSlug}/T${taskId}`], { cwd: repoPath, stdio: "ignore" });
  const taskDir = path.join(repoPath, "tasks", `T${taskId}`);
  fs.appendFileSync(path.join(taskDir, "journal.md"), `\n${journalLine}`, "utf-8");
  fs.writeFileSync(path.join(taskDir, "analysis.md"), journalLine, "utf-8");
  execFileSync("git", ["add", "--", path.join("tasks", `T${taskId}`)], { cwd: repoPath, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", `seed external evidence for ${fleetSlug}/T${taskId}`], { cwd: repoPath, stdio: "ignore" });
  execFileSync("git", ["checkout", "main"], { cwd: repoPath, stdio: "ignore" });
}
