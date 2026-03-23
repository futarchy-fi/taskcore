import * as http from "node:http";
import { execFileSync, spawn } from "node:child_process";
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
let defaultRepoPath: string;

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const taskCliPath = path.join(repoRoot, "core", "cli", "task.ts");
const tsxBin = path.join(repoRoot, "node_modules", ".bin", "tsx");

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

function createTaskBranchCommit(repoPath: string, branch: string): void {
  execFileSync("git", ["checkout", "-b", branch], { cwd: repoPath, stdio: "ignore" });
  const safeName = branch.replace(/[^a-zA-Z0-9]+/g, "-");
  fs.writeFileSync(path.join(repoPath, `${safeName}.md`), `${branch}\n`, "utf-8");
  execFileSync("git", ["add", "."], { cwd: repoPath, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", `prepare ${branch}`], { cwd: repoPath, stdio: "ignore" });
  execFileSync("git", ["checkout", "main"], { cwd: repoPath, stdio: "ignore" });
}

async function runTaskCli(cwd: string, args: string[], homeDir: string): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return await new Promise((resolve, reject) => {
    const child = spawn(tsxBin, [taskCliPath, ...args], {
      cwd,
      env: {
        ...process.env,
        HOME: homeDir,
        ORCHESTRATOR_PORT: String(port),
        TASKCORE_AGENT_ID: "coder",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf-8");
    child.stderr.setEncoding("utf-8");
    child.stdout.on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => {
      resolve({ status, stdout, stderr });
    });
  });
}

async function setup(): Promise<void> {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "taskcore-cli-task-"));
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
  defaultRepoPath = path.join(tmpDir, "default-code-repo");
  initRepo(defaultRepoPath);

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
    defaultCodeRepo: defaultRepoPath,
  };

  server = createHttpServer(core, config);
  await new Promise<void>((resolve) => {
    server.listen(port, "127.0.0.1", resolve);
  });
}

async function teardown(): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  core.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

beforeEach(setup);
afterEach(teardown);

test("task create infers repo metadata from the current git repo", async () => {
  const homeDir = path.join(tmpDir, "home-create");
  fs.mkdirSync(homeDir, { recursive: true });

  const cli = await runTaskCli(defaultRepoPath, ["create", "Repo task", "--description", "Infer repo from cwd"], homeDir);

  assert.equal(cli.status, 0, `stdout:
${cli.stdout}

stderr:
${cli.stderr}`);
  assert.match(String(cli.stdout), /Created T1: Repo task/);

  const taskRes = await request("GET", "/tasks/1");
  assert.equal(taskRes.status, 200);
  const task = (taskRes.body as { task: { metadata: Record<string, unknown> } }).task;
  assert.equal(task.metadata["repo"], defaultRepoPath);
});

test("task do refuses to create a root task without repo context or --repo", async () => {
  const homeDir = path.join(tmpDir, "home-do");
  fs.mkdirSync(homeDir, { recursive: true });

  const outsideDir = path.join(tmpDir, "outside");
  fs.mkdirSync(outsideDir, { recursive: true });

  const cli = await runTaskCli(outsideDir, ["do", "Missing repo task"], homeDir);

  assert.equal(cli.status, 1, `stdout:
${cli.stdout}

stderr:
${cli.stderr}`);
  assert.match(String(cli.stderr), /Cannot do task without repo metadata/);

  const listRes = await request("GET", "/tasks");
  assert.equal(listRes.status, 200);
  const tasks = (listRes.body as { tasks: unknown[] }).tasks;
  assert.equal(tasks.length, 0);
});

test("task log infers repo metadata and completes the task", async () => {
  createTaskBranchCommit(defaultRepoPath, "task/T1");

  const homeDir = path.join(tmpDir, "home-log");
  fs.mkdirSync(homeDir, { recursive: true });

  const cli = await runTaskCli(defaultRepoPath, ["log", "Retro task", "Updated README retroactively"], homeDir);

  assert.equal(cli.status, 0, `stdout:
${cli.stdout}

stderr:
${cli.stderr}`);
  assert.match(String(cli.stdout), /Logged T1: Retro task/);

  const taskRes = await request("GET", "/tasks/1");
  assert.equal(taskRes.status, 200);
  const task = (taskRes.body as { task: { terminal: string | null; metadata: Record<string, unknown> } }).task;
  assert.equal(task.terminal, "done");
  assert.equal(task.metadata["repo"], defaultRepoPath);
});
