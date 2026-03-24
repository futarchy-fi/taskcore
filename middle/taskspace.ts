import * as path from "node:path";
import type { Task } from "../core/types.js";
import type { Config, EvidenceMode } from "./config.js";

export interface TaskSpace {
  fleetSlug: string;
  fleetKey: string;
  fleetId: string;
  evidenceMode: EvidenceMode;
}

export interface TaskEvidenceStore extends TaskSpace {
  repoPath: string;
}

interface TaskSpaceOverrides {
  fleetSlug?: unknown;
  fleetKey?: unknown;
  fleetId?: unknown;
  evidenceMode?: unknown;
}

export function normalizeFleetSlug(value: unknown, fallback = "task"): string {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  const normalized = raw
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return normalized || fallback;
}

export function normalizeEvidenceMode(value: unknown, fallback: EvidenceMode = "inline"): EvidenceMode {
  return value === "inline" || value === "external" ? value : fallback;
}

export function defaultTaskEvidenceMode(
  metadata: Record<string, unknown> | null | undefined,
  config: Pick<Config, "defaultEvidenceMode">,
): EvidenceMode {
  return nonEmptyString(metadata?.["repo"]) ? config.defaultEvidenceMode : "external";
}

export function resolveTaskSpace(
  metadata: Record<string, unknown> | null | undefined,
  config: Pick<Config, "fleetSlug" | "fleetKey" | "fleetId" | "defaultEvidenceMode">,
): TaskSpace {
  const defaultFleetSlug = normalizeFleetSlug(config.fleetSlug, "task");
  return {
    fleetSlug: normalizeFleetSlug(metadata?.["fleet_slug"], defaultFleetSlug),
    fleetKey: nonEmptyString(metadata?.["fleet_key"]) ?? config.fleetKey,
    fleetId: nonEmptyString(metadata?.["fleet_id"]) ?? config.fleetId,
    evidenceMode: normalizeEvidenceMode(metadata?.["evidence_mode"], defaultTaskEvidenceMode(metadata, config)),
  };
}

export function buildTaskSpaceMetadata(
  config: Pick<Config, "fleetSlug" | "fleetKey" | "fleetId" | "defaultEvidenceMode">,
  seedMetadata?: Record<string, unknown> | null,
  overrides?: TaskSpaceOverrides,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...(seedMetadata ?? {}) };

  if (overrides?.fleetSlug !== undefined) merged["fleet_slug"] = overrides.fleetSlug;
  if (overrides?.fleetKey !== undefined) merged["fleet_key"] = overrides.fleetKey;
  if (overrides?.fleetId !== undefined) merged["fleet_id"] = overrides.fleetId;
  if (overrides?.evidenceMode !== undefined) merged["evidence_mode"] = overrides.evidenceMode;

  const resolved = resolveTaskSpace(merged, config);
  return {
    fleet_slug: resolved.fleetSlug,
    fleet_key: resolved.fleetKey,
    fleet_id: resolved.fleetId,
    evidence_mode: resolved.evidenceMode,
  };
}

export function inheritTaskSpaceMetadata(
  parent: Task,
  metadata: Record<string, unknown>,
  config: Pick<Config, "fleetSlug" | "fleetKey" | "fleetId" | "defaultEvidenceMode">,
): void {
  const parentSpace = resolveTaskSpace(parent.metadata, config);
  if (metadata["repo"] == null && parent.metadata["repo"] != null) metadata["repo"] = parent.metadata["repo"];
  if (metadata["base_branch"] == null && parent.metadata["base_branch"] != null) metadata["base_branch"] = parent.metadata["base_branch"];
  if (metadata["fleet_slug"] == null) metadata["fleet_slug"] = parentSpace.fleetSlug;
  if (metadata["fleet_key"] == null) metadata["fleet_key"] = parentSpace.fleetKey;
  if (metadata["fleet_id"] == null) metadata["fleet_id"] = parentSpace.fleetId;
  if (metadata["evidence_mode"] == null) metadata["evidence_mode"] = parentSpace.evidenceMode;
}


export function resolvePrimaryTaskEvidenceStore(
  metadata: Record<string, unknown> | null | undefined,
  config: Pick<Config, "fleetSlug" | "fleetKey" | "fleetId" | "defaultEvidenceMode" | "journalRepoPath" | "defaultCodeRepo">,
): TaskEvidenceStore {
  const taskSpace = resolveTaskSpace(metadata, config);
  const targetRepo = nonEmptyString(metadata?.["repo"]) ?? nonEmptyString(config.defaultCodeRepo);

  if (taskSpace.evidenceMode === "inline" && targetRepo) {
    return { ...taskSpace, repoPath: targetRepo };
  }

  return { ...taskSpace, evidenceMode: "external", repoPath: config.journalRepoPath };
}

export function resolveTaskEvidenceStores(
  metadata: Record<string, unknown> | null | undefined,
  config: Pick<Config, "fleetSlug" | "fleetKey" | "fleetId" | "defaultEvidenceMode" | "journalRepoPath" | "defaultCodeRepo">,
): TaskEvidenceStore[] {
  const taskSpace = resolveTaskSpace(metadata, config);
  const primary = resolvePrimaryTaskEvidenceStore(metadata, config);
  const stores = [primary];

  if (taskSpace.evidenceMode === "inline" && config.journalRepoPath && config.journalRepoPath !== primary.repoPath) {
    stores.push({
      ...taskSpace,
      evidenceMode: "external",
      repoPath: config.journalRepoPath,
    });
  }

  return stores;
}

export function taskBranch(taskId: string, fleetSlug = "task"): string {
  return `${normalizeFleetSlug(fleetSlug, "task")}/T${taskId}`;
}

export function taskBranchPattern(fleetSlug = "task"): string {
  return `${normalizeFleetSlug(fleetSlug, "task")}/T*`;
}

export function parseTaskBranch(branch: string): { fleetSlug: string; taskId: string } | null {
  const match = branch.match(/^([^/]+)\/T([^/]+)$/);
  if (!match) return null;
  return { fleetSlug: match[1]!, taskId: match[2]! };
}

export function taskEvidenceDir(
  taskId: string,
  fleetSlug: string,
  evidenceMode: EvidenceMode,
): string {
  return evidenceMode === "inline"
    ? path.join(".taskcore", normalizeFleetSlug(fleetSlug, "task"), `T${taskId}`)
    : path.join("tasks", `T${taskId}`);
}

export function taskJournalFile(
  taskId: string,
  fleetSlug: string,
  evidenceMode: EvidenceMode,
): string {
  return path.join(taskEvidenceDir(taskId, fleetSlug, evidenceMode), "journal.md");
}

export function taskFailureSummaryFile(
  taskId: string,
  fleetSlug: string,
  evidenceMode: EvidenceMode,
): string {
  return path.join(taskEvidenceDir(taskId, fleetSlug, evidenceMode), "failure-summary.md");
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}
