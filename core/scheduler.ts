import {
  computeCostRemaining,
  type Condition,
  type DependencyGraph,
  type DependencyGraphEdge,
  type Phase,
  type SystemState,
  type Task,
  type TaskId,
} from "./types.js";

function hasBlockingBeforeStartDeps(task: Task): boolean {
  return task.dependencies.some(
    (dependency) =>
      dependency.blocking &&
      dependency.timing === "before_start" &&
      dependency.status !== "fulfilled",
  );
}

/**
 * Determines whether a task is eligible for dispatch. A task is dispatchable
 * when it is non-terminal, in the "ready" condition, has no unresolved
 * blocking before-start dependencies, has remaining attempt budget, and has
 * remaining cost budget.
 *
 * @param task - The task to evaluate.
 * @returns `true` if the task can be dispatched for work.
 */
export function isDispatchable(task: Task): boolean {
  if (task.terminal !== null || task.phase === null || task.condition === null) {
    return false;
  }

  if (task.condition !== "ready") {
    return false;
  }

  if (hasBlockingBeforeStartDeps(task)) {
    return false;
  }

  const attemptBudget = task.attempts[task.phase];
  if (attemptBudget.used >= attemptBudget.max) {
    return false;
  }

  if (computeCostRemaining(task.cost) <= 0) {
    return false;
  }

  return true;
}

/**
 * Returns all dispatchable tasks in the system, sorted by creation time
 * (oldest first) with task id as a tiebreaker.
 *
 * @param state - The current system state.
 * @returns An ordered array of tasks eligible for dispatch.
 */
export function getDispatchableTasks(state: SystemState): Task[] {
  return Object.values(state.tasks)
    .filter((task) => isDispatchable(task))
    .sort((a, b) => {
      if (a.createdAt !== b.createdAt) {
        return a.createdAt - b.createdAt;
      }
      return a.id.localeCompare(b.id);
    });
}

/**
 * Returns all non-terminal tasks that match the given phase and condition.
 *
 * @param state - The current system state.
 * @param phase - The phase to filter by (e.g. "analysis", "execution").
 * @param condition - The condition to filter by (e.g. "ready", "active").
 * @returns An array of matching tasks.
 */
export function getTasksByState(state: SystemState, phase: Phase, condition: Condition): Task[] {
  return Object.values(state.tasks).filter(
    (task) => task.phase === phase && task.condition === condition && task.terminal === null,
  );
}

/**
 * Returns the immediate child tasks of the specified task.
 *
 * @param state - The current system state.
 * @param taskId - The id of the parent task.
 * @returns An array of child tasks, or an empty array if the task has no children or does not exist.
 */
export function getChildren(state: SystemState, taskId: TaskId): Task[] {
  const task = state.tasks[taskId];
  if (!task) {
    return [];
  }
  return task.children
    .map((childId) => state.tasks[childId])
    .filter((child): child is Task => child !== undefined);
}

/**
 * Walks the parent chain from the given task and returns all ancestor tasks,
 * ordered from immediate parent to root.
 *
 * @param state - The current system state.
 * @param taskId - The id of the task whose ancestors to retrieve.
 * @returns An array of ancestor tasks from nearest to farthest.
 */
export function getAncestors(state: SystemState, taskId: TaskId): Task[] {
  const ancestors: Task[] = [];
  let current = state.tasks[taskId];

  while (current?.parentId) {
    const parent = state.tasks[current.parentId];
    if (!parent) {
      break;
    }
    ancestors.push(parent);
    current = parent;
  }

  return ancestors;
}

/**
 * Builds a dependency graph from the current system state, collecting all
 * inter-task dependency edges.
 *
 * @param state - The current system state.
 * @returns A {@link DependencyGraph} containing all task nodes and dependency edges.
 */
export function getDependencyGraph(state: SystemState): DependencyGraph {
  const edges: DependencyGraphEdge[] = [];

  for (const task of Object.values(state.tasks)) {
    for (const dependency of task.dependencies) {
      edges.push({
        fromTaskId: task.id,
        dependencyId: dependency.id,
        to: dependency.target,
        blocking: dependency.blocking,
        timing: dependency.timing,
        status: dependency.status,
      });
    }
  }

  return {
    nodes: Object.keys(state.tasks),
    edges,
  };
}

function subtreeDepth(state: SystemState, taskId: TaskId): number {
  const task = state.tasks[taskId];
  if (!task || task.children.length === 0) {
    return 1;
  }

  let maxDepth = 0;
  for (const childId of task.children) {
    maxDepth = Math.max(maxDepth, subtreeDepth(state, childId));
  }

  return maxDepth + 1;
}

/**
 * Computes the critical path from the given root task by greedily following
 * the child with the deepest subtree at each level.
 *
 * @param state - The current system state.
 * @param rootTaskId - The id of the root task to start from.
 * @returns An ordered array of task ids forming the critical path from root to leaf.
 */
export function getCriticalPath(state: SystemState, rootTaskId: TaskId): TaskId[] {
  const path: TaskId[] = [];
  let current = state.tasks[rootTaskId];

  while (current) {
    path.push(current.id);
    if (current.children.length === 0) {
      break;
    }

    let nextChild: Task | undefined;
    let bestDepth = -1;
    for (const childId of current.children) {
      const child = state.tasks[childId];
      if (!child) {
        continue;
      }
      const depth = subtreeDepth(state, child.id);
      if (depth > bestDepth) {
        bestDepth = depth;
        nextChild = child;
      }
    }

    current = nextChild;
  }

  return path;
}
