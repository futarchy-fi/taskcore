import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { buildPrompt } from "../prompt.js";

test("buildPrompt points work tasks at evidence paths", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "taskcore-prompt-"));
  const evidenceRoot = path.join(tmpDir, "code-T1");

  const task = {
    id: "1",
    title: "Prompt evidence test",
    description: "Verify evidence guidance.",
    parentId: null,
    phase: "execution",
    metadata: {
      repo: path.join(tmpDir, "repo"),
      fleet_slug: "ff-core",
      evidence_mode: "inline",
    },
    failureSummaries: [],
    reviewState: null,
  } as never;

  const core = {
    getTask(taskId: string) {
      return taskId === "1" ? task : null;
    },
  } as never;

  const config = {
    workspaceDir: tmpDir,
    worktreeBaseDir: path.join(tmpDir, "worktrees"),
    defaultCodeRepo: null,
    fleetSlug: "task",
    fleetKey: "local/task",
    fleetId: "local/task",
    defaultEvidenceMode: "external",
    journalRepoPath: path.join(tmpDir, "journal"),
  } as never;

  const prompt = buildPrompt(core, "1", "work", config, {
    codeWorktreePath: evidenceRoot,
    evidenceWorktreePath: evidenceRoot,
  });

  assert.match(prompt, /- \*\*Evidence\*\*:/);
  assert.doesNotMatch(prompt, /- \*\*Journal\*\*:/);
  assert.match(prompt, /\.taskcore\/ff-core\/T1\//);
  assert.match(prompt, /journal\.md/);
});
