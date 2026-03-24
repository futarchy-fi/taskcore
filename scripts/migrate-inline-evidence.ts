#!/usr/bin/env node
import * as http from "node:http";

import { migrateInlineEvidence } from "../middle/evidence-migration.js";

interface Options {
  codeRepoPath: string;
  journalRepoPath: string;
  fleetSlug?: string;
  taskIds: string[];
  apply: boolean;
  apiBaseUrl?: string;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const reports = migrateInlineEvidence({
    codeRepoPath: options.codeRepoPath,
    journalRepoPath: options.journalRepoPath,
    fleetSlug: options.fleetSlug,
    taskIds: options.taskIds,
    apply: options.apply,
  });

  if (options.apply && options.apiBaseUrl) {
    for (const report of reports) {
      if (report.status !== "migrated" && report.status !== "noop") continue;
      await patchTaskEvidenceMode(options.apiBaseUrl, report.taskId);
    }
  }

  process.stdout.write(`${JSON.stringify({ ok: true, apply: options.apply, reports }, null, 2)}\n`);
}

function parseArgs(argv: string[]): Options {
  let codeRepoPath = "";
  let journalRepoPath = "";
  let fleetSlug: string | undefined;
  let apiBaseUrl: string | undefined;
  let apply = false;
  const taskIds: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    switch (arg) {
      case "--code-repo":
        codeRepoPath = argv[++i] ?? "";
        break;
      case "--journal-repo":
        journalRepoPath = argv[++i] ?? "";
        break;
      case "--fleet":
        fleetSlug = argv[++i] ?? "";
        break;
      case "--task":
        taskIds.push((argv[++i] ?? "").replace(/^T/i, ""));
        break;
      case "--api":
        apiBaseUrl = argv[++i] ?? "";
        break;
      case "--apply":
        apply = true;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!codeRepoPath || !journalRepoPath) {
    throw new Error("Usage: migrate-inline-evidence.ts --code-repo <path> --journal-repo <path> [--fleet <slug>] [--task <id>] [--api <baseUrl>] [--apply]");
  }

  return { codeRepoPath, journalRepoPath, fleetSlug, taskIds, apply, apiBaseUrl };
}

async function patchTaskEvidenceMode(apiBaseUrl: string, taskId: string): Promise<void> {
  await requestJson("PATCH", `${apiBaseUrl.replace(/\/$/, "")}/tasks/${taskId}/metadata`, {
    evidence_mode: "inline",
    reason: "migrate inline evidence",
  });
}

function requestJson(method: string, urlString: string, body: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const data = JSON.stringify(body);
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method,
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(data),
      },
      agent: false,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf-8");
        if ((res.statusCode ?? 500) >= 400) {
          reject(new Error(raw || `HTTP ${res.statusCode}`));
          return;
        }
        try {
          resolve(JSON.parse(raw));
        } catch {
          resolve(raw);
        }
      });
    });
    req.on("error", reject);
    req.write(data);
    req.end();
  });
}

void main().catch((error) => {
  process.stderr.write(`${String(error)}\n`);
  process.exit(1);
});
