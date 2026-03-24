import { execFileSync } from "node:child_process";
import * as http from "node:http";
import { test, describe, beforeEach, afterEach } from "node:test";
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { OrchestrationCore } from "../../core/index.js";
import { createHttpServer } from "../http.js";
import { loadConfig, type Config } from "../config.js";
import { initJournalRepo } from "../journal.js";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

let server: http.Server;
let core: OrchestrationCore;
let dbPath: string;
let tmpDir: string;
let port: number;
let config: Config;

function request(
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: urlPath,
        method,
        headers: data
          ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) }
          : {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf-8");
          try {
            resolve({ status: res.statusCode ?? 500, body: JSON.parse(raw) });
          } catch {
            resolve({ status: res.statusCode ?? 500, body: raw });
          }
        });
      },
    );
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

async function setup(): Promise<void> {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "taskcore-test-"));
  dbPath = path.join(tmpDir, "test.db");
  port = 0;
  const journalRepoPath = path.join(tmpDir, "journal");
  const worktreeBaseDir = path.join(tmpDir, "worktrees");
  const workspaceDir = path.join(tmpDir, "workspace");
  const agentRegistry = path.join(tmpDir, "registry.json");

  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(path.join(workspaceDir, "data"), { recursive: true });
  fs.writeFileSync(agentRegistry, JSON.stringify({
    agents: [
      { id: "coder", assignable: true, reviewer: true, consulted: true },
      { id: "analyst", assignable: true, reviewer: true, consulted: true },
      { id: "overseer", assignable: true, reviewer: true, consulted: true },
      { id: "hermes", assignable: true, reviewer: true, consulted: true },
    ],
  }, null, 2));
  initJournalRepo(journalRepoPath);

  core = new OrchestrationCore({
    dbPath,
    invariantChecks: true,
    snapshotEvery: 50,
  });

  config = {
    ...loadConfig(),
    port,
    dbPath,
    agentRegistry,
    workspaceDir,
    journalRepoPath,
    worktreeBaseDir,
    runtimeFile: "",
    fleetSlug: "task",
    fleetKey: "local/task",
    fleetId: "local/task",
    defaultEvidenceMode: "inline",
  };

  server = createHttpServer(core, config);
  await new Promise<void>((resolve) => {
    server.listen(port, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("expected HTTP server to bind to an ephemeral port");
  }
  port = address.port;
}

async function teardown(): Promise<void> {
  server.close();
  core.close();
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // Ignore
  }
}

function initRepo(repoPath: string): void {
  fs.mkdirSync(repoPath, { recursive: true });
  execFileSync("git", ["init", "--initial-branch=main"], { cwd: repoPath, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Taskcore Tests"], { cwd: repoPath, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "taskcore-tests@example.com"], { cwd: repoPath, stdio: "ignore" });
  fs.writeFileSync(path.join(repoPath, "README.md"), "# test\n", "utf-8");
  execFileSync("git", ["add", "README.md"], { cwd: repoPath, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: repoPath, stdio: "ignore" });
}

function refExists(repoPath: string, ref: string): boolean {
  try {
    execFileSync("git", ["rev-parse", "--verify", ref], { cwd: repoPath, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function createCommitOnBranch(
  repoPath: string,
  branch: string,
  fileName = "feature.txt",
): { branch: string; commit: string; parentCommit: string } {
  if (refExists(repoPath, branch)) {
    execFileSync("git", ["checkout", branch], { cwd: repoPath, stdio: "ignore" });
  } else {
    execFileSync("git", ["checkout", "-b", branch], { cwd: repoPath, stdio: "ignore" });
  }
  fs.writeFileSync(path.join(repoPath, fileName), `${branch}\n`, "utf-8");
  execFileSync("git", ["add", fileName], { cwd: repoPath, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", `work on ${branch}`], { cwd: repoPath, stdio: "ignore" });
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoPath, encoding: "utf-8" }).trim();
  const parentCommit = execFileSync("git", ["rev-parse", "HEAD^"], { cwd: repoPath, encoding: "utf-8" }).trim();
  execFileSync("git", ["checkout", "main"], { cwd: repoPath, stdio: "ignore" });
  return { branch, commit, parentCommit };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("HTTP API", () => {
  beforeEach(setup);
  afterEach(teardown);

  test("GET /health returns 200", async () => {
    const res = await request("GET", "/health");
    assert.equal(res.status, 200);
    const body = res.body as Record<string, unknown>;
    assert.equal(body["status"], "ok");
    assert.equal(body["taskCount"], 0);
  });

  test("POST /tasks creates a task", async () => {
    const res = await request("POST", "/tasks", {
      title: "Test task",
      description: "A test description",
      assignee: "coder",
      reviewer: "overseer",
      priority: "high",
    });
    assert.equal(res.status, 201);
    const body = res.body as Record<string, unknown>;
    assert.equal(body["taskId"], "1");
    assert.equal(body["status"], "created");
  });

  test("POST /tasks stamps default fleet metadata", async () => {
    await request("POST", "/tasks", {
      title: "Fleet defaults",
      description: "Verify default fleet metadata",
    });

    const res = await request("GET", "/tasks/1");
    assert.equal(res.status, 200);
    const body = res.body as { task: { metadata: Record<string, unknown> } };
    const metadata = body.task.metadata;
    assert.equal(metadata["fleet_slug"], "task");
    assert.equal(metadata["fleet_key"], "local/task");
    assert.equal(metadata["fleet_id"], "local/task");
    assert.equal(metadata["evidence_mode"], "external");
  });

  test("POST /tasks defaults repo-backed tasks to inline evidence", async () => {
    const repoPath = path.join(tmpDir, "code-repo");
    initRepo(repoPath);

    const createRes = await request("POST", "/tasks", {
      title: "Inline by default",
      description: "Managed repos should default to inline evidence",
      repo: repoPath,
      skipAnalysis: true,
    });
    assert.equal(createRes.status, 201);

    const taskRes = await request("GET", "/tasks/1");
    assert.equal(taskRes.status, 200);
    const taskBody = taskRes.body as { task: { metadata: Record<string, unknown> } };
    assert.equal(taskBody.task.metadata["repo"], repoPath);
    assert.equal(taskBody.task.metadata["evidence_mode"], "inline");

    const claimRes = await request("POST", "/tasks/1/claim", {
      agentId: "coder",
      source: "test",
      force: true,
    });
    assert.equal(claimRes.status, 200);
    const claimBody = claimRes.body as {
      workspace: { evidenceWorktree: string; codeWorktree: string; evidencePath: string };
    };
    assert.equal(claimBody.workspace.evidenceWorktree, claimBody.workspace.codeWorktree);
    assert.match(claimBody.workspace.evidencePath, /\.taskcore\/task\/T1\/$/);
  });

  test("POST /tasks preserves explicit external evidence override for repo-backed tasks", async () => {
    const repoPath = path.join(tmpDir, "code-repo");
    initRepo(repoPath);

    const createRes = await request("POST", "/tasks", {
      title: "External override",
      description: "Exceptional repos can opt back into external evidence",
      repo: repoPath,
      evidenceMode: "external",
      skipAnalysis: true,
    });
    assert.equal(createRes.status, 201);

    const taskRes = await request("GET", "/tasks/1");
    assert.equal(taskRes.status, 200);
    const taskBody = taskRes.body as { task: { metadata: Record<string, unknown> } };
    assert.equal(taskBody.task.metadata["evidence_mode"], "external");

    const claimRes = await request("POST", "/tasks/1/claim", {
      agentId: "coder",
      source: "test",
      force: true,
    });
    assert.equal(claimRes.status, 200);
    const claimBody = claimRes.body as {
      workspace: { evidenceWorktree: string; codeWorktree: string; evidencePath: string };
    };
    assert.notEqual(claimBody.workspace.evidenceWorktree, claimBody.workspace.codeWorktree);
    assert.match(claimBody.workspace.evidencePath, /tasks\/T1\/$/);
  });

  test("POST /tasks inherits repo, base branch, and fleet metadata from parent", async () => {
    const repoPath = path.join(tmpDir, "code-repo");
    initRepo(repoPath);

    const parentRes = await request("POST", "/tasks", {
      title: "Parent task",
      description: "Parent with task space metadata",
      repo: repoPath,
      baseBranch: "develop",
      fleetSlug: "ff-core",
      fleetKey: "github/futarchy-fi/core-fleet",
      fleetId: "fleet-001",
      evidenceMode: "inline",
    });
    assert.equal(parentRes.status, 201);

    const childRes = await request("POST", "/tasks", {
      title: "Child task",
      description: "Should inherit parent task-space metadata",
      parentId: "1",
    });
    assert.equal(childRes.status, 201);

    const res = await request("GET", "/tasks/2");
    assert.equal(res.status, 200);
    const body = res.body as { task: { metadata: Record<string, unknown> } };
    const metadata = body.task.metadata;
    assert.equal(metadata["repo"], repoPath);
    assert.equal(metadata["base_branch"], "develop");
    assert.equal(metadata["fleet_slug"], "ff-core");
    assert.equal(metadata["fleet_key"], "github/futarchy-fi/core-fleet");
    assert.equal(metadata["fleet_id"], "fleet-001");
    assert.equal(metadata["evidence_mode"], "inline");
  });

  test("GET /tasks/:id returns the task", async () => {
    await request("POST", "/tasks", {
      title: "Test task",
      description: "A test description",
      assignee: "coder",
    });

    const res = await request("GET", "/tasks/1");
    assert.equal(res.status, 200);
    const body = res.body as { task: { id: string; title: string } };
    assert.equal(body.task.id, "1");
    assert.equal(body.task.title, "Test task");
  });

  test("GET /tasks/:id returns 404 for missing task", async () => {
    const res = await request("GET", "/tasks/999");
    assert.equal(res.status, 404);
  });

  test("GET /tasks/:id/events returns events for existing task", async () => {
    await request("POST", "/tasks", {
      title: "Events task",
      description: "Task with events",
      assignee: "coder",
    });

    const leaseRes = await request("POST", "/tasks/1/events", {
      type: "LeaseGranted",
      taskId: "1",
      ts: Date.now(),
      fenceToken: 1,
      agentId: "coder",
      phase: "analysis",
      leaseTimeout: 600000,
      sessionId: "session-1",
      sessionType: "fresh",
      contextBudget: 100,
      agentContext: {
        sessionId: "session-1",
        agentId: "coder",
        memoryRef: null,
        contextTokens: null,
        modelId: "test",
      },
    });
    assert.equal(leaseRes.status, 200);

    const res = await request("GET", "/tasks/1/events");
    assert.equal(res.status, 200);
    const body = res.body as { events: Array<{ type: string }> };
    assert.ok(body.events.length >= 2);
    assert.equal(body.events[0]?.type, "TaskCreated");
  });

  test("GET /tasks/:id/events returns 404 for missing task", async () => {
    const res = await request("GET", "/tasks/999/events");
    assert.equal(res.status, 404);
  });

  test("GET /tasks lists all tasks", async () => {
    await request("POST", "/tasks", { title: "T1", description: "D1" });
    await request("POST", "/tasks", { title: "T2", description: "D2" });

    const res = await request("GET", "/tasks");
    assert.equal(res.status, 200);
    const body = res.body as { tasks: unknown[] };
    assert.equal(body.tasks.length, 2);
  });

  test("GET /dispatchable lists dispatchable tasks", async () => {
    await request("POST", "/tasks", {
      title: "Ready task",
      description: "Should be dispatchable",
      assignee: "coder",
    });

    const res = await request("GET", "/dispatchable");
    assert.equal(res.status, 200);
    const body = res.body as { tasks: unknown[] };
    assert.ok(body.tasks.length > 0);
  });

  test("POST /tasks validates required fields", async () => {
    const res = await request("POST", "/tasks", { title: "" });
    assert.equal(res.status, 400);
  });

  test("404 for unknown routes", async () => {
    const res = await request("GET", "/not-a-route");
    assert.equal(res.status, 404);
  });

  test("PATCH /tasks/:id/metadata updates priority", async () => {
    await request("POST", "/tasks", {
      title: "Metadata test",
      description: "Test metadata update",
      assignee: "coder",
      priority: "low",
    });

    const res = await request("PATCH", "/tasks/1/metadata", {
      priority: "critical",
      reason: "Urgent reprioritization",
    });
    assert.equal(res.status, 200);
    const body = res.body as { ok: boolean; metadata: Record<string, unknown> };
    assert.equal(body.ok, true);
    assert.equal(body.metadata["priority"], "critical");
    assert.equal(body.metadata["assignee"], "coder"); // unchanged
  });

  test("PATCH /tasks/:id/metadata updates assignee", async () => {
    await request("POST", "/tasks", {
      title: "Reassign test",
      description: "Test assignee change",
      assignee: "coder",
    });

    const res = await request("PATCH", "/tasks/1/metadata", {
      assignee: "analyst",
      reason: "Reassigned to analyst",
    });
    assert.equal(res.status, 200);
    const body = res.body as { ok: boolean; metadata: Record<string, unknown> };
    assert.equal(body.metadata["assignee"], "analyst");
  });

  test("PATCH /tasks/:id/metadata rejects invalid priority", async () => {
    await request("POST", "/tasks", {
      title: "Bad priority test",
      description: "Invalid priority value",
    });

    const res = await request("PATCH", "/tasks/1/metadata", {
      priority: "super-urgent",
    });
    assert.equal(res.status, 422);
  });

  test("PATCH /tasks/:id/metadata returns 404 for missing task", async () => {
    const res = await request("PATCH", "/tasks/999/metadata", {
      priority: "high",
    });
    assert.equal(res.status, 404);
  });

  test("POST /tasks rejects unknown assignee", async () => {
    const res = await request("POST", "/tasks", {
      title: "Bad assignee test",
      description: "Unknown agent",
      assignee: "nonexistent-agent",
    });
    assert.equal(res.status, 422);
    const body = res.body as { error: string; message: string };
    assert.equal(body.error, "invalid_role");
    assert.ok(body.message.includes("nonexistent-agent"));
  });

  test("PATCH /tasks/:id/metadata rejects unknown assignee", async () => {
    await request("POST", "/tasks", {
      title: "Valid task",
      description: "Will try to update with bad assignee",
    });

    const res = await request("PATCH", "/tasks/1/metadata", {
      assignee: "ghost-agent",
    });
    assert.equal(res.status, 422);
    const body = res.body as { error: string };
    assert.equal(body.error, "invalid_role");
  });

  test("PATCH /tasks/:id/metadata allows null assignee (remove)", async () => {
    await request("POST", "/tasks", {
      title: "Null assignee test",
      description: "Should allow null to remove",
      assignee: "coder",
    });

    const res = await request("PATCH", "/tasks/1/metadata", {
      assignee: null,
      reason: "Unassign",
    });
    assert.equal(res.status, 200);
  });

  test("PATCH /tasks/:id/metadata rejects empty patch", async () => {
    await request("POST", "/tasks", {
      title: "Empty patch test",
      description: "No fields to update",
    });

    const res = await request("PATCH", "/tasks/1/metadata", {
      reason: "Just a reason, no changes",
    });
    assert.equal(res.status, 400);
  });

  test("full lifecycle: create → auto-analysis → dispatch → review → done", async () => {
    // Create task
    const createRes = await request("POST", "/tasks", {
      title: "Lifecycle test",
      description: "Full lifecycle",
      assignee: "coder",
      reviewer: "overseer",
      skipAnalysis: true,
    });
    assert.equal(createRes.status, 201);

    // Task should be in execution.ready (skipAnalysis=true)
    let taskRes = await request("GET", "/tasks/1");
    let task = (taskRes.body as { task: { phase: string; condition: string } }).task;
    assert.equal(task.phase, "execution");
    assert.equal(task.condition, "ready");

    // Simulate dispatch: LeaseGranted (now includes agentContext)
    const fenceToken = 1;
    const sessionId = "test-session";

    let evRes = await request("POST", "/tasks/1/events", {
      type: "LeaseGranted",
      taskId: "1",
      ts: Date.now(),
      fenceToken,
      agentId: "coder",
      phase: "execution",
      leaseTimeout: 600000,
      sessionId,
      sessionType: "fresh",
      contextBudget: 100,
      agentContext: {
        sessionId,
        agentId: "coder",
        memoryRef: null,
        contextTokens: null,
        modelId: "test",
      },
    });
    assert.equal(evRes.status, 200);

    // Task should be in execution.active
    taskRes = await request("GET", "/tasks/1");
    task = (taskRes.body as { task: { phase: string; condition: string } }).task;
    assert.equal(task.phase, "execution");
    assert.equal(task.condition, "active");

    // Agent reports: review
    const reviewRes = await request("POST", "/tasks/1/status", {
      status: "review",
      evidence: "Work is done",
    });
    assert.equal(reviewRes.status, 200);

    // Task should be in review.ready
    taskRes = await request("GET", "/tasks/1");
    task = (taskRes.body as { task: { phase: string; condition: string } }).task;
    assert.equal(task.phase, "review");
    assert.equal(task.condition, "ready");

    // Simulate reviewer dispatch
    const reviewFence = 2;

    await request("POST", "/tasks/1/events", {
      type: "LeaseGranted",
      taskId: "1",
      ts: Date.now(),
      fenceToken: reviewFence,
      agentId: "hermes",
      phase: "review",
      leaseTimeout: 600000,
      sessionId: "review-session",
      sessionType: "fresh",
      contextBudget: 100,
      agentContext: {
        sessionId: "review-session",
        agentId: "hermes",
        memoryRef: null,
        contextTokens: null,
        modelId: "test",
      },
    });

    // Reviewer approves: done
    const doneRes = await request("POST", "/tasks/1/status", {
      status: "done",
      evidence: "Looks good, approved",
    });
    assert.equal(doneRes.status, 200);

    // Task should be terminal: done
    taskRes = await request("GET", "/tasks/1");
    const finalTask = (taskRes.body as { task: { terminal: string | null } }).task;
    assert.equal(finalTask.terminal, "done");
  });

  test("claim creates workspace context and journal endpoints append/read", async () => {
    await request("POST", "/tasks", {
      title: "Claim workspace test",
      description: "Verify claim returns workspace and journal routes work",
      assignee: "coder",
    });

    const claimRes = await request("POST", "/tasks/1/claim", {
      agentId: "coder",
      source: "test",
    });
    assert.equal(claimRes.status, 200);
    const claimBody = claimRes.body as { workspace?: { evidencePath?: string | null } };
    assert.ok(claimBody.workspace);
    assert.ok(claimBody.workspace?.evidencePath);

    const writeRes = await request("POST", "/tasks/1/journal", {
      entry: "Starting implementation",
    });
    assert.equal(writeRes.status, 200);
    const writeBody = writeRes.body as { evidencePath?: string };
    assert.ok(writeBody.evidencePath);

    const readRes = await request("GET", "/tasks/1/journal");
    assert.equal(readRes.status, 200);
    const readBody = readRes.body as { content: string };
    assert.ok(readBody.content.includes("Starting implementation"));
  });

  test("claim falls back to repo HEAD when requested base branch is missing", async () => {
    const repoPath = path.join(tmpDir, "code-repo");
    initRepo(repoPath);

    await request("POST", "/tasks", {
      title: "Claim fallback test",
      description: "Claim should still create a code worktree when base branch is missing",
      assignee: "coder",
      repo: repoPath,
      baseBranch: "missing-base",
      skipAnalysis: true,
    });

    const claimRes = await request("POST", "/tasks/1/claim", {
      agentId: "coder",
      source: "test",
    });
    assert.equal(claimRes.status, 200);

    const claimBody = claimRes.body as {
      workspace?: { codeWorktree?: string | null };
      warnings?: string[];
    };
    assert.ok(claimBody.workspace?.codeWorktree);
    assert.deepEqual(claimBody.warnings ?? [], []);

    const codeWorktree = claimBody.workspace?.codeWorktree!;
    assert.equal(fs.existsSync(codeWorktree), true);
    assert.equal(
      execFileSync("git", ["branch", "--show-current"], { cwd: codeWorktree, encoding: "utf-8" }).trim(),
      "task/T1",
    );
    assert.equal(fs.existsSync(path.join(codeWorktree, "README.md")), true);
  });

  test("claim uses inline evidence storage in the code worktree", async () => {
    const repoPath = path.join(tmpDir, "code-repo");
    initRepo(repoPath);

    const createRes = await request("POST", "/tasks", {
      title: "Fleet-aware claim",
      description: "Claim should use fleet-aware branches and inline evidence paths",
      assignee: "coder",
      repo: repoPath,
      fleetSlug: "ff-core",
      evidenceMode: "inline",
      skipAnalysis: true,
    });
    assert.equal(createRes.status, 201);

    const claimRes = await request("POST", "/tasks/1/claim", {
      agentId: "coder",
      source: "test",
    });
    assert.equal(claimRes.status, 200);

    const claimBody = claimRes.body as {
      workspace?: {
        evidenceWorktree?: string | null;
        evidencePath?: string | null;
        codeWorktree?: string | null;
      };
      warnings?: string[];
    };
    assert.ok(claimBody.workspace?.evidenceWorktree);
    assert.ok(claimBody.workspace?.evidencePath);
    assert.ok(claimBody.workspace?.codeWorktree);
    assert.deepEqual(claimBody.warnings ?? [], []);

    const evidenceWorktree = claimBody.workspace?.evidenceWorktree!;
    const evidencePath = claimBody.workspace?.evidencePath!;
    const codeWorktree = claimBody.workspace?.codeWorktree!;
    const expectedEvidenceSuffix = `${path.join(".taskcore", "ff-core", "T1")}${path.sep}`;

    assert.equal(evidenceWorktree, codeWorktree);
    assert.equal(fs.existsSync(path.join(config.worktreeBaseDir, "journal-T1")), false);
    assert.equal(
      execFileSync("git", ["branch", "--show-current"], { cwd: codeWorktree, encoding: "utf-8" }).trim(),
      "ff-core/T1",
    );
    assert.equal(evidencePath.endsWith(expectedEvidenceSuffix), true);
    assert.equal(refExists(config.journalRepoPath, "refs/heads/ff-core/T1"), false);

    fs.writeFileSync(path.join(codeWorktree, "WIP.txt"), "uncommitted work\n", "utf-8");

    const writeRes = await request("POST", "/tasks/1/journal", {
      entry: "Fleet-aware journal entry",
    });
    assert.equal(writeRes.status, 200);
    const writeBody = writeRes.body as { evidencePath?: string };
    assert.equal(writeBody.evidencePath?.endsWith(expectedEvidenceSuffix), true);

    const status = execFileSync("git", ["status", "--short"], { cwd: codeWorktree, encoding: "utf-8" });
    assert.match(status, /\?\? WIP\.txt/);

    const branchJournal = execFileSync(
      "git",
      ["show", "ff-core/T1:.taskcore/ff-core/T1/journal.md"],
      { cwd: codeWorktree, encoding: "utf-8" },
    );
    assert.match(branchJournal, /Fleet-aware journal entry/);

    const readRes = await request("GET", "/tasks/1/journal");
    assert.equal(readRes.status, 200);
    const readBody = readRes.body as { content: string };
    assert.match(readBody.content, /Fleet-aware journal entry/);
  });

  test("GET \/tasks\/:id\/journal falls back to legacy external storage for migrated inline reads", async () => {
    const repoPath = path.join(tmpDir, "code-repo");
    initRepo(repoPath);

    await request("POST", "/tasks", {
      title: "Legacy journal fallback",
      description: "Read should still find legacy external journal content",
      assignee: "coder",
      repo: repoPath,
      evidenceMode: "external",
      skipAnalysis: true,
    });

    const claimRes = await request("POST", "/tasks/1/claim", {
      agentId: "coder",
      source: "test",
    });
    assert.equal(claimRes.status, 200);

    const writeRes = await request("POST", "/tasks/1/journal", {
      entry: "Legacy external journal entry",
    });
    assert.equal(writeRes.status, 200);
    assert.equal(refExists(config.journalRepoPath, "refs/heads/task/T1"), true);

    const patchRes = await request("PATCH", "/tasks/1/metadata", {
      evidence_mode: "inline",
      reason: "simulate migrated inline task",
    });
    assert.equal(patchRes.status, 200);

    const readRes = await request("GET", "/tasks/1/journal");
    assert.equal(readRes.status, 200);
    const readBody = readRes.body as { content: string };
    assert.match(readBody.content, /Legacy external journal entry/);
  });

  test("status done completes execution task directly when no reviewer is configured", async () => {
    await request("POST", "/tasks", {
      title: "Direct completion",
      description: "No reviewer task can complete from execution",
      assignee: "coder",
      skipAnalysis: true,
    });

    await request("POST", "/tasks/1/events", {
      type: "LeaseGranted",
      taskId: "1",
      ts: Date.now(),
      fenceToken: 1,
      agentId: "coder",
      phase: "execution",
      leaseTimeout: 600000,
      sessionId: "s-direct",
      sessionType: "fresh",
      contextBudget: 100,
      agentContext: {
        sessionId: "s-direct",
        agentId: "coder",
        memoryRef: null,
        contextTokens: null,
        modelId: "test",
      },
    });

    const doneRes = await request("POST", "/tasks/1/status", {
      status: "done",
      evidence: "Execution work complete",
    });
    assert.equal(doneRes.status, 200);

    const taskRes = await request("GET", "/tasks/1");
    const task = (taskRes.body as { task: { terminal: string | null } }).task;
    assert.equal(task.terminal, "done");
  });

  test("status done leaves commit-evidence metadata untouched on invalid state", async () => {
    const repoPath = path.join(tmpDir, "code-repo");
    initRepo(repoPath);
    const stateRef = createCommitOnBranch(repoPath, "ff-core/T1");

    await request("POST", "/tasks", {
      title: "Invalid done state",
      description: "Done should not patch metadata when the task is not active",
      assignee: "coder",
      repo: repoPath,
      fleetSlug: "ff-core",
      skipAnalysis: true,
    });

    const doneRes = await request("POST", "/tasks/1/status", {
      status: "done",
      evidence: "not actually active",
      stateRef,
    });
    assert.equal(doneRes.status, 409);

    const taskRes = await request("GET", "/tasks/1");
    const metadata = (taskRes.body as { task: { metadata: Record<string, unknown> } }).task.metadata;
    assert.equal(Object.hasOwn(metadata, "reviewDecisionStateRef"), false);
  });

  test("status review requires commit evidence for managed-repo tasks", async () => {
    const repoPath = path.join(tmpDir, "code-repo");
    initRepo(repoPath);

    await request("POST", "/tasks", {
      title: "Managed submit",
      description: "Submitting managed repo work should require a commit hash",
      assignee: "coder",
      reviewer: "overseer",
      repo: repoPath,
      fleetSlug: "ff-core",
      skipAnalysis: true,
    });

    await request("POST", "/tasks/1/events", {
      type: "LeaseGranted",
      taskId: "1",
      ts: Date.now(),
      fenceToken: 1,
      agentId: "coder",
      phase: "execution",
      leaseTimeout: 600000,
      sessionId: "submit-managed",
      sessionType: "fresh",
      contextBudget: 100,
      agentContext: {
        sessionId: "submit-managed",
        agentId: "coder",
        memoryRef: null,
        contextTokens: null,
        modelId: "test",
      },
    });

    const reviewRes = await request("POST", "/tasks/1/status", {
      status: "review",
      evidence: "ready",
    });
    assert.equal(reviewRes.status, 422);
    const body = reviewRes.body as { error: string; message: string };
    assert.equal(body.error, "commit_required");
    assert.match(body.message, /real commit hash/i);
  });

  test("status review records submittedStateRef for managed-repo tasks", async () => {
    const repoPath = path.join(tmpDir, "code-repo");
    initRepo(repoPath);
    const stateRef = createCommitOnBranch(repoPath, "ff-core/T1");

    await request("POST", "/tasks", {
      title: "Managed submit success",
      description: "Submitting managed repo work should record the stateRef",
      assignee: "coder",
      reviewer: "overseer",
      repo: repoPath,
      fleetSlug: "ff-core",
      skipAnalysis: true,
    });

    await request("POST", "/tasks/1/events", {
      type: "LeaseGranted",
      taskId: "1",
      ts: Date.now(),
      fenceToken: 1,
      agentId: "coder",
      phase: "execution",
      leaseTimeout: 600000,
      sessionId: "submit-managed-ok",
      sessionType: "fresh",
      contextBudget: 100,
      agentContext: {
        sessionId: "submit-managed-ok",
        agentId: "coder",
        memoryRef: null,
        contextTokens: null,
        modelId: "test",
      },
    });

    const reviewRes = await request("POST", "/tasks/1/status", {
      status: "review",
      evidence: "ready",
      stateRef,
    });
    assert.equal(reviewRes.status, 200);

    const taskRes = await request("GET", "/tasks/1");
    const task = (taskRes.body as { task: { phase: string; condition: string; metadata: Record<string, unknown> } }).task;
    assert.equal(task.phase, "review");
    assert.equal(task.condition, "ready");
    assert.deepEqual(task.metadata["submittedStateRef"], stateRef);
  });

  test("status done rejects stateRef commits from the wrong task branch", async () => {
    const repoPath = path.join(tmpDir, "code-repo");
    initRepo(repoPath);
    createCommitOnBranch(repoPath, "ff-core/T1", "expected.txt");
    const wrongStateRef = createCommitOnBranch(repoPath, "other/T1", "wrong.txt");

    await request("POST", "/tasks", {
      title: "Managed completion mismatch",
      description: "Completion should validate the fleet task branch",
      assignee: "coder",
      repo: repoPath,
      fleetSlug: "ff-core",
      skipAnalysis: true,
    });

    await request("POST", "/tasks/1/events", {
      type: "LeaseGranted",
      taskId: "1",
      ts: Date.now(),
      fenceToken: 1,
      agentId: "coder",
      phase: "execution",
      leaseTimeout: 600000,
      sessionId: "done-managed-mismatch",
      sessionType: "fresh",
      contextBudget: 100,
      agentContext: {
        sessionId: "done-managed-mismatch",
        agentId: "coder",
        memoryRef: null,
        contextTokens: null,
        modelId: "test",
      },
    });

    const doneRes = await request("POST", "/tasks/1/status", {
      status: "done",
      evidence: "finished",
      stateRef: wrongStateRef,
    });
    assert.equal(doneRes.status, 422);
    const body = doneRes.body as { error: string; message: string };
    assert.equal(body.error, "verification_failed");
    assert.match(body.message, /does not match expected task branch/i);
  });

  test("status pending requires commit evidence for managed-repo review decisions", async () => {
    const repoPath = path.join(tmpDir, "code-repo");
    initRepo(repoPath);
    const stateRef = createCommitOnBranch(repoPath, "ff-core/T1");

    await request("POST", "/tasks", {
      title: "Managed review decision",
      description: "Review decisions should carry commit evidence",
      assignee: "coder",
      reviewer: "overseer",
      repo: repoPath,
      fleetSlug: "ff-core",
      skipAnalysis: true,
    });

    await request("POST", "/tasks/1/events", {
      type: "LeaseGranted",
      taskId: "1",
      ts: Date.now(),
      fenceToken: 1,
      agentId: "coder",
      phase: "execution",
      leaseTimeout: 600000,
      sessionId: "managed-review-submit",
      sessionType: "fresh",
      contextBudget: 100,
      agentContext: {
        sessionId: "managed-review-submit",
        agentId: "coder",
        memoryRef: null,
        contextTokens: null,
        modelId: "test",
      },
    });

    const reviewRes = await request("POST", "/tasks/1/status", {
      status: "review",
      evidence: "ready",
      stateRef,
    });
    assert.equal(reviewRes.status, 200);

    await request("POST", "/tasks/1/events", {
      type: "LeaseGranted",
      taskId: "1",
      ts: Date.now() + 1,
      fenceToken: 2,
      agentId: "overseer",
      phase: "review",
      leaseTimeout: 600000,
      sessionId: "managed-review-decision",
      sessionType: "fresh",
      contextBudget: 100,
      agentContext: {
        sessionId: "managed-review-decision",
        agentId: "overseer",
        memoryRef: null,
        contextTokens: null,
        modelId: "test",
      },
    });

    const pendingRes = await request("POST", "/tasks/1/status", {
      status: "pending",
      evidence: "needs fixes",
    });
    assert.equal(pendingRes.status, 422);
    const body = pendingRes.body as { error: string; message: string };
    assert.equal(body.error, "commit_required");
    assert.match(body.message, /real commit hash/i);
  });

  test("status done without explicit stateRef derives managed review approval stateRef into TaskCompleted", async () => {
    const repoPath = path.join(tmpDir, "code-repo");
    initRepo(repoPath);
    const stateRef = createCommitOnBranch(repoPath, "ff-core/T1");

    await request("POST", "/tasks", {
      title: "Managed review approval",
      description: "Approval should keep the submitted commit evidence in TaskCompleted",
      assignee: "coder",
      reviewer: "overseer",
      repo: repoPath,
      fleetSlug: "ff-core",
      skipAnalysis: true,
    });

    await request("POST", "/tasks/1/events", {
      type: "LeaseGranted",
      taskId: "1",
      ts: Date.now(),
      fenceToken: 1,
      agentId: "coder",
      phase: "execution",
      leaseTimeout: 600000,
      sessionId: "managed-review-approve-submit",
      sessionType: "fresh",
      contextBudget: 100,
      agentContext: {
        sessionId: "managed-review-approve-submit",
        agentId: "coder",
        memoryRef: null,
        contextTokens: null,
        modelId: "test",
      },
    });

    const reviewRes = await request("POST", "/tasks/1/status", {
      status: "review",
      evidence: "ready",
      stateRef,
    });
    assert.equal(reviewRes.status, 200);
    const advancedStateRef = createCommitOnBranch(repoPath, "ff-core/T1", "post-review.txt");
    assert.notDeepEqual(advancedStateRef, stateRef);

    await request("POST", "/tasks/1/events", {
      type: "LeaseGranted",
      taskId: "1",
      ts: Date.now() + 1,
      fenceToken: 2,
      agentId: "overseer",
      phase: "review",
      leaseTimeout: 600000,
      sessionId: "managed-review-approve-final",
      sessionType: "fresh",
      contextBudget: 100,
      agentContext: {
        sessionId: "managed-review-approve-final",
        agentId: "overseer",
        memoryRef: null,
        contextTokens: null,
        modelId: "test",
      },
    });

    const doneRes = await request("POST", "/tasks/1/status", {
      status: "done",
      evidence: "looks good",
    });
    assert.equal(doneRes.status, 200);

    const taskRes = await request("GET", "/tasks/1");
    assert.equal(taskRes.status, 200);
    const task = (taskRes.body as {
      task: {
        terminal: string | null;
        stateRef: Record<string, unknown> | null;
        metadata: Record<string, unknown>;
      };
    }).task;
    assert.equal(task.terminal, "done");
    assert.deepEqual(task.stateRef, stateRef);
    assert.deepEqual(task.metadata["submittedStateRef"], stateRef);
    assert.deepEqual(task.metadata["reviewDecisionStateRef"], stateRef);

    const eventsRes = await request("GET", "/tasks/1/events");
    assert.equal(eventsRes.status, 200);
    const events = (eventsRes.body as { events: Array<Record<string, unknown>> }).events;
    const completed = events.find((event) => event["type"] === "TaskCompleted");
    assert.ok(completed);
    assert.deepEqual(completed["stateRef"], stateRef);
  });

  test("decompose commit requires commit evidence for managed-repo tasks", async () => {
    const repoPath = path.join(tmpDir, "code-repo");
    initRepo(repoPath);

    await request("POST", "/tasks", {
      title: "Managed decomposition",
      description: "Decomposition should require commit evidence",
      assignee: "coder",
      repo: repoPath,
      fleetSlug: "ff-core",
    });

    await request("POST", "/tasks/1/events", {
      type: "LeaseGranted",
      taskId: "1",
      ts: Date.now(),
      fenceToken: 1,
      agentId: "coder",
      phase: "analysis",
      leaseTimeout: 600000,
      sessionId: "decompose-managed",
      sessionType: "fresh",
      contextBudget: 100,
      agentContext: {
        sessionId: "decompose-managed",
        agentId: "coder",
        memoryRef: null,
        contextTokens: null,
        modelId: "test",
      },
    });

    const startRes = await request("POST", "/tasks/1/decompose/start");
    assert.equal(startRes.status, 200);

    const addRes = await request("POST", "/tasks/1/decompose/add-child", {
      title: "Child work",
      description: "Do a bounded step",
      costAllocation: 5,
    });
    assert.equal(addRes.status, 200);

    const commitRes = await request("POST", "/tasks/1/decompose/commit", {
      approach: "Split the work",
    });
    assert.equal(commitRes.status, 422);
    const body = commitRes.body as { error: string; message: string };
    assert.equal(body.error, "commit_required");
    assert.match(body.message, /real commit hash/i);
  });

  test("decompose commit leaves metadata untouched on invalid state", async () => {
    const repoPath = path.join(tmpDir, "code-repo");
    initRepo(repoPath);
    const stateRef = createCommitOnBranch(repoPath, "ff-core/T1");

    await request("POST", "/tasks", {
      title: "Invalid incremental decompose",
      description: "Invalid decomposition commit should not patch metadata",
      assignee: "coder",
      repo: repoPath,
      fleetSlug: "ff-core",
    });

    const claimRes = await request("POST", "/tasks/1/claim", {
      agentId: "coder",
      source: "test",
    });
    assert.equal(claimRes.status, 200);

    const startRes = await request("POST", "/tasks/1/decompose/start");
    assert.equal(startRes.status, 200);

    const addRes = await request("POST", "/tasks/1/decompose/add-child", {
      title: "Child work",
      description: "Do a bounded step",
      costAllocation: 5,
    });
    assert.equal(addRes.status, 200);

    const executeRes = await request("POST", "/tasks/1/status", {
      status: "execute",
    });
    assert.equal(executeRes.status, 200);

    const commitRes = await request("POST", "/tasks/1/decompose/commit", {
      approach: "Too late now",
      stateRef,
    });
    assert.equal(commitRes.status, 409);

    const taskRes = await request("GET", "/tasks/1");
    const metadata = (taskRes.body as { task: { metadata: Record<string, unknown> } }).task.metadata;
    assert.equal(Object.hasOwn(metadata, "decompositionStateRef"), false);
  });

  test("one-shot decompose leaves metadata untouched on invalid state", async () => {
    const repoPath = path.join(tmpDir, "code-repo");
    initRepo(repoPath);
    const stateRef = createCommitOnBranch(repoPath, "ff-core/T1");

    await request("POST", "/tasks", {
      title: "Invalid one-shot decompose",
      description: "Invalid one-shot decomposition should not patch metadata",
      assignee: "coder",
      repo: repoPath,
      fleetSlug: "ff-core",
      skipAnalysis: true,
    });

    const decomposeRes = await request("POST", "/tasks/1/decompose", {
      stateRef,
      children: [
        {
          title: "Child work",
          description: "Do a bounded step",
          costAllocation: 5,
        },
      ],
    });
    assert.equal(decomposeRes.status, 409);

    const taskRes = await request("GET", "/tasks/1");
    const metadata = (taskRes.body as { task: { metadata: Record<string, unknown> } }).task.metadata;
    assert.equal(Object.hasOwn(metadata, "decompositionStateRef"), false);
  });

  test("decompose cancel clears pending incremental session", async () => {
    await request("POST", "/tasks", {
      title: "Cancel decompose",
      description: "Check decompose cancel endpoint",
      assignee: "coder",
    });

    await request("POST", "/tasks/1/claim", {
      agentId: "coder",
      source: "test",
    });

    const startRes = await request("POST", "/tasks/1/decompose/start");
    assert.equal(startRes.status, 200);

    const cancelRes = await request("POST", "/tasks/1/decompose/cancel");
    assert.equal(cancelRes.status, 200);
    const cancelBody = cancelRes.body as { canceled: boolean };
    assert.equal(cancelBody.canceled, true);
  });
});
