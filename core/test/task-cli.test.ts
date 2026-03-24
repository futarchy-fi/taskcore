import * as http from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { beforeEach, afterEach, test } from "node:test";
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { OrchestrationCore } from "../index.js";
import { createHttpServer } from "../../middle/http.js";
import { loadConfig, type Config } from "../../middle/config.js";
import { initJournalRepo } from "../../middle/journal.js";

let server: http.Server;
let core: OrchestrationCore;
let tmpDir: string;
let port: number;
let config: Config;

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const tsxBin = path.join(repoRoot, "node_modules", ".bin", "tsx");
const cliEntry = path.join(repoRoot, "core", "cli", "task.ts");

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
        agent: false,
        headers: data
          ? {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(data),
          }
          : {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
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

function initRepo(repoPath: string): void {
  fs.mkdirSync(repoPath, { recursive: true });
  execFileSync("git", ["init", "--initial-branch=main"], { cwd: repoPath, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Taskcore Tests"], { cwd: repoPath, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "taskcore-tests@example.com"], { cwd: repoPath, stdio: "ignore" });
  fs.writeFileSync(path.join(repoPath, "README.md"), "# test\n", "utf-8");
  execFileSync("git", ["add", "README.md"], { cwd: repoPath, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: repoPath, stdio: "ignore" });
}

function runCli(
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(tsxBin, [cliEntry, ...args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";

    child.stdout.setEncoding("utf-8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });

    child.stderr.setEncoding("utf-8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    child.on("error", reject);
    child.on("close", (status) => {
      resolve({ status, stdout, stderr });
    });
  });
}

async function setup(): Promise<void> {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "taskcore-task-cli-"));
  const dbPath = path.join(tmpDir, "test.db");
  port = 20800 + Math.floor(Math.random() * 1000);
  const journalRepoPath = path.join(tmpDir, "journal");
  const worktreeBaseDir = path.join(tmpDir, "worktrees");
  const workspaceDir = path.join(tmpDir, "workspace");
  const agentRegistry = path.join(tmpDir, "registry.json");

  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(path.join(workspaceDir, "data"), { recursive: true });
  fs.writeFileSync(agentRegistry, JSON.stringify({
    agents: [
      { id: "coder", assignable: true, reviewer: true, consulted: true },
      { id: "overseer", assignable: true, reviewer: true, consulted: true },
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
}

async function teardown(): Promise<void> {
  server.closeIdleConnections?.();
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  core.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

beforeEach(setup);
afterEach(teardown);

test("task claim writes .task/context.json with evidencePath for inline tasks", async () => {
  const repoPath = path.join(tmpDir, "code-repo");
  initRepo(repoPath);

  const createRes = await request("POST", "/tasks", {
    title: "Inline evidence claim",
    description: "Verify task claim stores evidencePath context",
    assignee: "coder",
    repo: repoPath,
    fleetSlug: "ff-core",
    evidenceMode: "inline",
    skipAnalysis: true,
  });
  assert.equal(createRes.status, 201);

  const env = {
    ...process.env,
    HOME: tmpDir,
    ORCHESTRATOR_PORT: String(port),
    TASKCORE_AGENT_ID: "coder",
  };

  const claim = await runCli(["claim", "1"], {
    cwd: repoRoot,
    env,
  });
  assert.equal(claim.status, 0, `stdout:
${claim.stdout}

stderr:
${claim.stderr}`);
  assert.match(claim.stdout, /Evidence:/);
  assert.doesNotMatch(claim.stdout, /Journal:/);

  const codeWorktree = path.join(config.worktreeBaseDir, "code-T1");
  const contextDir = path.join(codeWorktree, ".task");
  const contextPath = path.join(contextDir, "context.json");
  assert.equal(fs.existsSync(contextPath), true);
  assert.equal(fs.statSync(contextDir).isDirectory(), true);

  const context = JSON.parse(fs.readFileSync(contextPath, "utf-8")) as Record<string, unknown>;
  assert.equal(typeof context["evidencePath"], "string");
  assert.equal((context["evidencePath"] as string).endsWith(`${path.join(".taskcore", "ff-core", "T1")}${path.sep}`), true);
  assert.equal(context["codeWorktree"], codeWorktree);
  assert.equal(Object.hasOwn(context, "journalPath"), false);

  const activePath = path.join(tmpDir, ".taskcore", "active", "coder.json");
  assert.equal(fs.existsSync(activePath), true);
  const active = JSON.parse(fs.readFileSync(activePath, "utf-8")) as Record<string, unknown>;
  assert.equal(active["evidencePath"], context["evidencePath"]);
  assert.equal(Object.hasOwn(active, "journalPath"), false);

  const worktree = await runCli(["worktree"], {
    cwd: codeWorktree,
    env,
  });
  assert.equal(worktree.status, 0, `stdout:
${worktree.stdout}

stderr:
${worktree.stderr}`);
  assert.match(worktree.stdout, /Evidence:/);
  assert.doesNotMatch(worktree.stdout, /Journal:/);
  assert.match(worktree.stdout, /\.taskcore\/ff-core\/T1\//);
});

test("task create preserves explicit external override for repo tasks", async () => {
  const repoPath = path.join(tmpDir, "code-repo");
  initRepo(repoPath);

  const env = {
    ...process.env,
    HOME: tmpDir,
    ORCHESTRATOR_PORT: String(port),
    TASKCORE_AGENT_ID: "coder",
  };

  const create = await runCli([
    "create",
    "External override",
    "--description",
    "Keep evidence in the external journal repo",
    "--repo",
    repoPath,
    "--evidence-mode",
    "external",
  ], {
    cwd: repoRoot,
    env,
  });
  assert.equal(create.status, 0, `stdout:
${create.stdout}

stderr:
${create.stderr}`);

  const taskRes = await request("GET", "/tasks/1");
  assert.equal(taskRes.status, 200);
  const taskBody = taskRes.body as { task: { metadata: Record<string, unknown> } };
  assert.equal(taskBody.task.metadata["repo"], repoPath);
  assert.equal(taskBody.task.metadata["evidence_mode"], "external");

  const claim = await runCli(["claim", "1"], {
    cwd: repoRoot,
    env,
  });
  assert.equal(claim.status, 0, `stdout:
${claim.stdout}

stderr:
${claim.stderr}`);
  assert.match(claim.stdout, /Evidence:/);
  assert.match(claim.stdout, /tasks\/T1\//);
  assert.doesNotMatch(claim.stdout, /\.taskcore\/task\/T1\//);
});
