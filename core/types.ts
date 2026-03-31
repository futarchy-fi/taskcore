/** Unique identifier for a task. */
export type TaskId = string;
/** Unique identifier for an agent. */
export type AgentId = string;
/** Unique identifier for a session. */
export type SessionId = string;
/** Unique identifier for a checkpoint. */
export type CheckpointId = string;
/** Unique identifier for a dependency link. */
export type DependencyId = string;
/** Unix-epoch millisecond timestamp. */
export type Timestamp = number;
/** Duration in milliseconds. */
export type Duration = number;

/** Lifecycle phase a task passes through in order. */
export type Phase = "analysis" | "decomposition" | "execution" | "review";
/** Within-phase readiness condition of a task. */
export type Condition = "ready" | "active" | "waiting" | "retryWait" | "exhausted";
/** Terminal (final) outcome of a task. */
export type Terminal = "done" | "failed" | "blocked" | "canceled";

/** All valid phases in lifecycle order. */
export const PHASES: readonly Phase[] = ["analysis", "decomposition", "execution", "review"];
/** All valid within-phase conditions. */
export const CONDITIONS: readonly Condition[] = ["ready", "active", "waiting", "retryWait", "exhausted"];
/** All valid terminal outcomes. */
export const TERMINALS: readonly Terminal[] = ["done", "failed", "blocked", "canceled"];

/** Per-phase attempt counter tracking used vs maximum allowed attempts. */
export interface AttemptBudget {
  used: number;
  max: number;
}

/** Attempt budgets for every lifecycle phase. */
export interface AttemptBudgets {
  analysis: AttemptBudget;
  decomposition: AttemptBudget;
  execution: AttemptBudget;
  review: AttemptBudget;
}

/** Input shape for specifying maximum attempts per phase (used omitted, defaults to 0). */
export interface AttemptBudgetMaxInput {
  analysis: { max: number };
  decomposition: { max: number };
  execution: { max: number };
  review: { max: number };
}

/** Default maximum attempt budgets applied when creating a new task. */
export const DEFAULT_ATTEMPT_BUDGETS: AttemptBudgetMaxInput = {
  analysis: { max: 4 },
  decomposition: { max: 3 },
  execution: { max: 8 },
  review: { max: 6 },
};

/** Cost accounting for a task: tracks allocation, consumption, and child cost flows. */
export interface CostBudget {
  allocated: number;
  consumed: number;
  childAllocated: number;
  childRecovered: number;
}

/** A dependency link from one task to another entity. */
export interface Dependency {
  id: DependencyId;
  type: "task" | "consultation" | "ack" | "external";
  target: string;
  blocking: boolean;
  timing: "before_start" | "during";
  status: "pending" | "fulfilled" | "timed_out" | "skipped";
}

/** Git-like pointer to a specific state (branch + commit). */
export interface StateRef {
  branch: string;
  commit: string;
  parentCommit: string;
}

/** Reference to a saved checkpoint with its state and context. */
export interface CheckpointRef {
  id: CheckpointId;
  stateRef: StateRef;
  createdAt: Timestamp;
  reason: string;
  phase: Phase;
  condition: Condition;
}

/** Record of a decomposition approach and its outcome. */
export interface ApproachRecord {
  version: number;
  description: string;
  childIds: TaskId[];
  outcome: "active" | "succeeded" | "failed" | "superseded";
  failureSummary: string | null;
}

/** Structured summary of why a task or approach failed, for learning propagation. */
export interface FailureSummary {
  childId: TaskId | null;
  approach: string;
  whatFailed: string;
  whatWasLearned: string;
  artifactRef: StateRef | null;
}

/** Rule excluding specific context from a child's view during review. */
export interface IsolationRule {
  exclude: string;
  reason: string;
}

/** Configuration for whether and how review is conducted on a task. */
export interface ReviewConfig {
  required: boolean;
  attemptBudget: number;
  isolationRules: IsolationRule[];
}

/** A single reviewer's verdict for one review round. */
export interface ReviewVerdict {
  reviewer: AgentId;
  round: number;
  verdict: "approve" | "changes_requested" | "reject" | "needs_discussion";
  reasoning: string;
}

/** Aggregate review state tracking rounds, verdicts, and consensus status. */
export interface ReviewState {
  round: number;
  verdicts: ReviewVerdict[];
  status: "collecting" | "consensus" | "escalated";
}

/** Wait state caused by an unresolved dependency. */
export interface DependencyWaitState {
  dependencyId: DependencyId;
  returnPhase: Phase;
  returnCondition: Condition;
}

/** Wait state caused by sequential sibling ordering. */
export interface SiblingTurnWaitState {
  kind: "sibling_turn";
  parentId: TaskId;
}

/** Discriminated union of reasons a task may be in a waiting condition. */
export type WaitState = DependencyWaitState | SiblingTurnWaitState;

/** Type guard: returns true if `ws` is a sibling-turn wait. */
export function isSiblingTurnWait(ws: WaitState): ws is SiblingTurnWaitState {
  return "kind" in ws && ws.kind === "sibling_turn";
}

/** Type guard: returns true if `ws` is a dependency wait. */
export function isDependencyWait(ws: WaitState): ws is DependencyWaitState {
  return "dependencyId" in ws;
}

// ---------------------------------------------------------------------------
// Sequential coordination
// ---------------------------------------------------------------------------

/** Coordination state for sequential child execution within a parent task. */
export interface SequentialCoordination {
  mode: "legacy_parallel" | "sequential_children";
  reviewBetweenChildren: boolean;
  childOrder: TaskId[];
  nextChildIndex: number;
  activeChildId: TaskId | null;
  lastCompletedChildId: TaskId | null;
}

/** The central domain entity — a unit of work that progresses through phases toward a terminal state. */
export interface Task {
  id: TaskId;
  title: string;
  description: string;
  parentId: TaskId | null;
  rootId: TaskId;

  phase: Phase | null;
  condition: Condition | null;
  terminal: Terminal | null;

  currentFenceToken: number;
  leasedTo: AgentId | null;
  leaseExpiresAt: Timestamp | null;
  retryAfter: Timestamp | null;
  lastAgentExitAt: Timestamp | null;

  attempts: AttemptBudgets;

  cost: CostBudget;

  decompositionVersion: number;
  children: TaskId[];
  checkpoints: TaskId[];
  costRecoveredToParent: boolean;
  triggeredCheckpoints: TaskId[];
  completionRule: "and";

  dependencies: Dependency[];

  approachHistory: ApproachRecord[];
  failureSummaries: FailureSummary[];
  failureDigestVersion: number;
  terminalSummary: FailureSummary | null;

  stateRef: StateRef | null;
  checkpointRefs: CheckpointRef[];

  reviewConfig: ReviewConfig | null;
  reviewState: ReviewState | null;

  sessionPolicy: "fresh" | "continuable";
  currentSessionId: SessionId | null;

  contextIsolation: IsolationRule[];
  contextBudget: number;

  waitState: WaitState | null;

  coordination: SequentialCoordination | null;

  lastCompletionVerification: CompletionVerification | null;

  createdAt: Timestamp;
  updatedAt: Timestamp;
  metadata: Record<string, unknown>;
}

/** Snapshot of the agent session that produced an event or action. */
export interface AgentContext {
  sessionId: SessionId;
  agentId: AgentId;
  memoryRef: string | null;
  contextTokens: number | null;
  modelId: string;
}

/** Origin descriptor attached to every event (core clock, middle layer, agent, or human). */
export interface EventSource {
  type: "core" | "middle" | "agent" | "human";
  id: string;
}

/** Common fields shared by all event types. */
export interface BaseEvent {
  type: string;
  taskId: TaskId;
  ts: Timestamp;
}

/** Emitted when a new task is created. */
export interface TaskCreated extends BaseEvent {
  type: "TaskCreated";
  title: string;
  description: string;
  parentId: TaskId | null;
  rootId: TaskId;
  initialPhase: Phase;
  initialCondition: Condition;
  attemptBudgets: AttemptBudgetMaxInput;
  costBudget: number;
  dependencies: Dependency[];
  reviewConfig: ReviewConfig | null;
  skipAnalysis: boolean;
  metadata: Record<string, unknown>;
  source: EventSource;
}

/** Emitted when an agent is granted an exclusive lease on a task. */
export interface LeaseGranted extends BaseEvent {
  type: "LeaseGranted";
  fenceToken: number;
  agentId: AgentId;
  phase: Phase;
  leaseTimeout: Duration;
  sessionId: SessionId;
  sessionType: "fresh" | "continued";
  contextBudget: number;
  agentContext: AgentContext;
}

/** Emitted by the core clock when a task's lease times out. */
export interface LeaseExpired extends BaseEvent {
  type: "LeaseExpired";
  fenceToken: number;
  reason: "timeout";
  source: EventSource;
}

/** Emitted when an agent voluntarily releases its lease on a task. */
export interface LeaseReleased extends BaseEvent {
  type: "LeaseReleased";
  fenceToken: number;
  reason: string;
  phase: Phase;
  workPerformed: boolean;
  source: EventSource;
}

/** Emitted when an active lease's timeout is extended. */
export interface LeaseExtended extends BaseEvent {
  type: "LeaseExtended";
  fenceToken: number;
  leaseTimeout: Duration;
  source: EventSource;
}

/** @deprecated Legacy event — now a no-op. LeaseGranted includes agentContext directly. */
export interface AgentStarted extends BaseEvent {
  type: "AgentStarted";
  fenceToken: number;
  agentContext: AgentContext;
}

/** Emitted when an agent process exits (normally or abnormally). */
export interface AgentExited extends BaseEvent {
  type: "AgentExited";
  fenceToken: number;
  exitCode: number;
  reportedCost: number;
  agentContext: AgentContext;
}

/** Emitted when an agent reports cost consumption against a task's budget. */
export interface CostReported extends BaseEvent {
  type: "CostReported";
  fenceToken: number;
  reportedCost: number;
  source: EventSource;
}

/** Reason codes for phase/condition transitions within a task. */
export type PhaseTransitionReason =
  | "decision_execute"
  | "decision_decompose"
  | "work_complete"
  | "too_complex"
  | "approach_not_viable"
  | "changes_requested"
  | "wrong_approach"
  | "needs_redecomp"
  | "add_children"
  | "children_all_failed"
  | "children_created"
  | "children_complete"
  | "child_review_due";

/** Emitted when a task transitions between phases or conditions. */
export interface PhaseTransition extends BaseEvent {
  type: "PhaseTransition";
  from: { phase: Phase; condition: Condition };
  to: { phase: Phase; condition: Condition };
  reasonCode: PhaseTransitionReason;
  reason: string;
  fenceToken: number;
  agentContext: AgentContext;
}

/** Emitted when an agent requests to wait on a dependency before resuming. */
export interface WaitRequested extends BaseEvent {
  type: "WaitRequested";
  fenceToken: number;
  dependency: Dependency;
  returnPhase: Phase;
  returnCondition: Condition;
  agentContext: AgentContext;
}

/** Emitted when a previously requested wait is resolved (fulfilled, timed out, or redirected). */
export interface WaitResolved extends BaseEvent {
  type: "WaitResolved";
  dependencyId: DependencyId;
  resolution: "fulfilled" | "timed_out" | "redirected";
  action: "resume" | "redirect_to_analysis" | "block" | "redirect_wait";
  payload: unknown;
  source: EventSource;
  summary?: FailureSummary;
}

/** Emitted when a task dependency is satisfied by the depended-on task reaching a terminal state. */
export interface DependencySatisfied extends BaseEvent {
  type: "DependencySatisfied";
  dependencyId: DependencyId;
  satisfiedBy: TaskId;
  source: EventSource;
}

/** Emitted when a task is scheduled for retry after a failure with a backoff delay. */
export interface RetryScheduled extends BaseEvent {
  type: "RetryScheduled";
  fenceToken: number;
  reason: "agent_crashed" | "agent_timeout" | "lease_expired" | "no_progress" | "agent_exit_followup_timeout" | "orphaned_on_restart";
  retryAfter: Timestamp;
  phase: Phase;
  attemptNumber: number;
}

/** Emitted by the core clock when a task's retry backoff period has elapsed. */
export interface BackoffExpired extends BaseEvent {
  type: "BackoffExpired";
  phase: Phase;
  source: EventSource;
}

/** Specification for a child task within a decomposition. */
export interface DecompositionChildSpec {
  taskId: TaskId;
  title: string;
  description: string;
  costAllocation: number;
  skipAnalysis: boolean;
  dependencies: Dependency[];
  attemptBudgets?: AttemptBudgetMaxInput;
  reviewConfig?: ReviewConfig | null;
  metadata?: Record<string, unknown>;
}

/** Emitted when a task is decomposed into child tasks. */
export interface DecompositionCreated extends BaseEvent {
  type: "DecompositionCreated";
  fenceToken: number;
  version: number;
  children: DecompositionChildSpec[];
  checkpoints: TaskId[];
  completionRule: "and";
  agentContext: AgentContext;
  coordinationMode?: { mode: "sequential_children"; reviewBetweenChildren: boolean } | null;
}

/** Emitted when a child task is activated in sequential coordination. */
export interface ChildActivated extends BaseEvent {
  type: "ChildActivated";
  parentId: TaskId;
  index: number;
  source: EventSource;
}

// ---------------------------------------------------------------------------
// Child review decisions (Phase 3: parent mediation)
// ---------------------------------------------------------------------------

/** Parent's decision after reviewing a completed sequential child. */
export type ChildReviewDecision =
  | "continue_next_child"
  | "redecompose_remaining"
  | "stop_children";

/** Emitted when a parent submits its review decision for a completed sequential child. */
export interface ChildReviewDecisionSubmitted extends BaseEvent {
  type: "ChildReviewDecisionSubmitted";
  childId: TaskId;
  decision: ChildReviewDecision;
  fenceToken: number;
  notes: string;
  agentContext: AgentContext;
}

/** Emitted when unused cost budget is recovered from a terminal child back to its parent. */
export interface ChildCostRecovered extends BaseEvent {
  type: "ChildCostRecovered";
  childId: TaskId;
  recoveredAmount: number;
  source: EventSource;
}

/** Emitted when a checkpoint child reaches a terminal state, waking the parent. */
export interface CheckpointTriggered extends BaseEvent {
  type: "CheckpointTriggered";
  childId: TaskId;
  source: EventSource;
}

/** Emitted when a state checkpoint is saved for a task. */
export interface CheckpointCreated extends BaseEvent {
  type: "CheckpointCreated";
  checkpointId: CheckpointId;
  stateRef: StateRef;
  reason: string;
  phase: Phase;
  condition: Condition;
}

/** Emitted when a task's state is reverted to a previous checkpoint. */
export interface StateReverted extends BaseEvent {
  type: "StateReverted";
  revertTo: CheckpointId;
  targetStateRef: StateRef;
  reason: string;
  preserving: string[];
  source: EventSource;
}

/** Emitted when a reviewer submits a verdict for a task's review round. */
export interface ReviewVerdictSubmitted extends BaseEvent {
  type: "ReviewVerdictSubmitted";
  fenceToken: number;
  reviewer: AgentId;
  round: number;
  verdict: "approve" | "changes_requested" | "reject" | "needs_discussion";
  reasoning: string;
  agentContext: AgentContext;
}

/** Emitted when the review policy reaches a consensus outcome. */
export interface ReviewPolicyMet extends BaseEvent {
  type: "ReviewPolicyMet";
  outcome: "approved" | "changes_requested" | "escalated";
  summary: string;
  source: EventSource;
}

// ---------------------------------------------------------------------------
// Completion verification
// ---------------------------------------------------------------------------

/** Category of artifact that can serve as completion evidence. */
export type ArtifactKind = "journal" | "code" | "pr" | "file";

/** Evidence of a produced artifact used during completion verification. */
export interface ArtifactEvidence {
  kind: ArtifactKind;
  path?: string;
  sizeBytes?: number;
  repo?: string;
  branch?: string;
  baseRef?: string | null;
  headRef?: string | null;
  aheadCount?: number | null;
  changedFiles?: string[];
  prUrl?: string | null;
}

/** Result of verifying whether a task's claimed completion is backed by artifacts. */
export interface CompletionVerification {
  passed: boolean;
  reason: string;
  checkedAt: string;
  evidence: ArtifactEvidence[];
}

/** Emitted when a completion verification result is recorded on a task. */
export interface CompletionVerificationRecorded extends BaseEvent {
  type: "CompletionVerificationRecorded";
  verification: CompletionVerification;
}

/** Emitted when a task reaches the "done" terminal state. */
export interface TaskCompleted extends BaseEvent {
  type: "TaskCompleted";
  stateRef: StateRef;
}

/** Emitted when a task reaches the "failed" terminal state. */
export interface TaskFailed extends BaseEvent {
  type: "TaskFailed";
  reason: "budget_exhausted" | "cost_exhausted" | "review_rejected";
  phase: Phase;
  summary: FailureSummary;
}

/** Emitted by the core clock when a task's attempt or cost budget is exhausted. */
export interface TaskExhausted extends BaseEvent {
  type: "TaskExhausted";
  reason: "budget_exhausted" | "cost_exhausted";
  phase: Phase;
  source: EventSource;
}

/** Emitted when a task's attempt or cost budget is increased (e.g. by a human or parent). */
export interface BudgetIncreased extends BaseEvent {
  type: "BudgetIncreased";
  attemptBudgetIncrease: Partial<AttemptBudgetMaxInput> | null;
  costBudgetIncrease: number;
  reason: string;
  source: EventSource;
}

/** Emitted when a task reaches the "blocked" terminal state. */
export interface TaskBlocked extends BaseEvent {
  type: "TaskBlocked";
  reason: string;
  reasonCode: string;
  summary: FailureSummary;
  source: EventSource;
}

/** Emitted when a task is canceled (parent redecomposition, manual, or dependency failure). */
export interface TaskCanceled extends BaseEvent {
  type: "TaskCanceled";
  reason: "parent_redecomposed" | "manual" | "dependency_failed";
  source: EventSource;
}

/** Emitted when a terminal task is revived back into an active phase. */
export interface TaskRevived extends BaseEvent {
  type: "TaskRevived";
  phase: Phase;
  resetAttempts: Phase[];
  reason: string;
  source: EventSource;
}

/** Emitted when a task is moved to a different parent (and possibly a different root). */
export interface TaskReparented extends BaseEvent {
  type: "TaskReparented";
  oldParentId: TaskId | null;
  newParentId: TaskId;
  oldRootId: TaskId;
  newRootId: TaskId;
  source: EventSource;
}

/** Emitted when arbitrary key-value metadata is patched on a task. */
export interface MetadataUpdated extends BaseEvent {
  type: "MetadataUpdated";
  patch: Record<string, unknown>;
  reason: string;
  source: EventSource;
}

/** Discriminated union of all event types in the system. */
export type Event =
  | TaskCreated
  | LeaseGranted
  | LeaseExpired
  | LeaseReleased
  | LeaseExtended
  | AgentStarted
  | AgentExited
  | CostReported
  | PhaseTransition
  | WaitRequested
  | WaitResolved
  | DependencySatisfied
  | RetryScheduled
  | BackoffExpired
  | DecompositionCreated
  | ChildActivated
  | ChildReviewDecisionSubmitted
  | ChildCostRecovered
  | CheckpointTriggered
  | CheckpointCreated
  | StateReverted
  | ReviewVerdictSubmitted
  | ReviewPolicyMet
  | CompletionVerificationRecorded
  | TaskCompleted
  | TaskFailed
  | TaskExhausted
  | BudgetIncreased
  | TaskBlocked
  | TaskCanceled
  | TaskRevived
  | TaskReparented
  | MetadataUpdated;

/** String literal union of all event type discriminators. */
export type EventType = Event["type"];

/** Wraps an event with its global sequence number for ordering. */
export interface EventEnvelope {
  sequence: number;
  event: Event;
}

/** Complete in-memory state of the task system (all tasks + event log). */
export interface SystemState {
  tasks: Record<TaskId, Task>;
  events: EventEnvelope[];
  sequence: number;
}

/** Structured error returned when event validation fails. */
export interface ValidationError {
  code: string;
  message: string;
  taskId?: TaskId;
  eventType?: EventType;
  details?: Record<string, unknown>;
}

/** Rust-style result type: either a success value or an error. */
export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

/** Output of reducing an event: the updated state plus any side-effect events emitted. */
export interface ReduceResult {
  state: SystemState;
  emitted: Event[];
}

/** Edge in the task dependency graph. */
export interface DependencyGraphEdge {
  fromTaskId: TaskId;
  dependencyId: DependencyId;
  to: string;
  blocking: boolean;
  timing: "before_start" | "during";
  status: Dependency["status"];
}

/** Graph of inter-task dependency relationships. */
export interface DependencyGraph {
  nodes: TaskId[];
  edges: DependencyGraphEdge[];
}

/** Recursive tree node for visualizing the task decomposition hierarchy. */
export interface SearchTreeNode {
  taskId: TaskId;
  title: string;
  terminal: Terminal | null;
  phase: Phase | null;
  condition: Condition | null;
  approaches: ApproachRecord[];
  children: SearchTreeNode[];
}

/** Cost breakdown for a single task within a cost summary. */
export interface CostSummaryEntry {
  taskId: TaskId;
  allocated: number;
  consumed: number;
  remaining: number;
}

/** Aggregate cost summary for a root task and all its descendants. */
export interface CostSummary {
  rootTaskId: TaskId;
  allocated: number;
  consumed: number;
  remaining: number;
  entries: CostSummaryEntry[];
}

/** A persisted snapshot of system state at a given sequence number. */
export interface SnapshotRow {
  sequence: number;
  state: SystemState;
  createdAt: number;
}

/**
 * Persistence backend contract. Both SQLite and JSONL backends implement this.
 * The core treats persistence as an opaque append-only event store with
 * optional snapshot support.
 */
export interface Persistence {
  appendEvent(event: Event): number;
  loadEventsSince(sequence: number): EventEnvelope[];
  loadTaskEvents(taskId: string): EventEnvelope[];
  saveSnapshot(state: SystemState): void;
  loadLatestSnapshot(): SnapshotRow | null;
  rebuildState(reducer: (state: SystemState, event: Event) => SystemState): SystemState;
  truncateAll(): void;
  close(): void;
  /** Reset internal sequence counter (used after corrupt-data recovery) */
  resetSequence?(sequence: number): void;
}

/** Configuration options for initializing the core engine. */
export interface CoreOptions {
  dbPath: string;
  eventLogDir?: string;
  persistenceBackend?: "jsonl" | "sqlite";
  snapshotEvery?: number;
  clockPollMs?: number;
  invariantChecks?: boolean;
}

/** Compute the effective remaining cost budget: allocated minus consumed minus child-allocated plus child-recovered. */
export function computeCostRemaining(cost: CostBudget): number {
  return cost.allocated - cost.consumed - cost.childAllocated + cost.childRecovered;
}

/** Create a fresh {@link AttemptBudgets} from max-only input, initializing all `used` counters to 0. */
export function cloneAttemptBudgets(input: AttemptBudgetMaxInput): AttemptBudgets {
  return {
    analysis: { used: 0, max: input.analysis.max },
    decomposition: { used: 0, max: input.decomposition.max },
    execution: { used: 0, max: input.execution.max },
    review: { used: 0, max: input.review.max },
  };
}

/** Returns true if the task has reached any terminal state. */
export function isTerminalTask(task: Task): boolean {
  return task.terminal !== null;
}

/** Create an empty system state with no tasks and sequence starting at 0. */
export function createInitialState(): SystemState {
  return {
    tasks: {},
    events: [],
    sequence: 0,
  };
}
