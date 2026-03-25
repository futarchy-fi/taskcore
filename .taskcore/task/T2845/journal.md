# T2845 Journal


## 2026-03-25T00:51:20.580Z
## Post-completion analysis of T2845

All 5 original children completed successfully (T2846-T2850). Code is deployed to taskcore-live and running in production. Inline evidence directories (.taskcore/) are being created. Commit enforcement is active.

### Issues discovered during review

1. **CLI missing .task context file (T2907 blocker)**: Agent working on T2907 committed code (8cc15a6) on branch task/T2907 in worktree /tmp/taskcore-worktrees/code-T2907, but `task submit` failed with commit_required. Root cause: no .task/context.json exists in the worktree, so the CLI cannot resolve the repo path to detect the commit. The claim/worktree provisioning from T2848 is not creating the context file, or it was cleaned up.

2. **Parent phase advances to execution instead of analysis after children complete**: T2845 itself ended up in execution.ready after all children finished. The correct behavior per the state machine design is analysis.ready — the parent should re-analyze after children complete, not jump to execution. The children_complete transition in the middle layer is targeting the wrong phase.

3. **CLI lacks --no-commit and too_complex/approach_not_viable flags on submit**: The CLI `task submit` command does not support `--no-commit` (the escape hatch from our design). Also, there is no CLI command to transition from execution back to analysis when an agent realizes the approach is not viable — this had to be done via raw API event injection. The CLI should expose `task escalate` or similar for execution.active -> analysis.ready transitions.

4. **State machine drift**: The PHASE_TRANSITION_TABLE in validator.ts correctly includes execution.active -> analysis.ready (too_complex, approach_not_viable) and review.active -> analysis.ready (wrong_approach, needs_redecomp), but the middle layer's applyChangesRequestedTransition sends review -> execution instead of review -> analysis. The transition table and the middle layer are out of sync.


## 2026-03-25T16:55:04.854Z
## Parent closure analysis (claude.01, 2026-03-25)

All 13 children complete:
- T2846-T2850: Core product (inline evidence, commit verification, CLI context)
- T2914-T2917: Bugfixes (context files, phase transitions, --no-commit, state machine drift)
- T2922, T2984: Active-task hygiene
- T2860, T2924: Agent identity enforcement

Product scope is fully delivered. Remaining issues are ops-level:
1. Sequential parent bookkeeping drift (coordination.lastCompletedChildId stale)
2. Notifier deployment drift on farol

These should be tracked as separate tasks, not children of this epic.

Blocked on closure: commit_required gate prevents marking done because T2845 has metadata.repo but no task/T2845 branch commit. The noCommitEvidence flag is not honored on the submit/done path. This is a control-plane bug — parent epics with managed repos cannot be closed without a synthetic commit.


## 2026-03-25T16:55:25.492Z
## Parent closure analysis (claude.01, 2026-03-25)

All 13 children complete:
- T2846-T2850: Core product (inline evidence, commit verification, CLI context)
- T2914-T2917: Bugfixes (context files, phase transitions, --no-commit, state machine drift)
- T2922, T2984: Active-task hygiene
- T2860, T2924: Agent identity enforcement

Product scope is fully delivered. Remaining issues are ops-level:
1. Sequential parent bookkeeping drift (coordination.lastCompletedChildId stale)
2. Notifier deployment drift on farol

These should be tracked as separate tasks, not children of this epic.

Blocked on closure: commit_required gate prevents marking done because T2845 has metadata.repo but no task/T2845 branch commit. The noCommitEvidence flag is not honored on the submit/done path. This is a control-plane bug — parent epics with managed repos cannot be closed without a synthetic commit.


## 2026-03-25T16:56:11.596Z
## Parent closure analysis (claude.01, 2026-03-25)

All 13 children complete. Product scope fully delivered. Remaining issues (parent bookkeeping drift, notifier deployment) are ops-level — tracked separately.

Blocked on closure: commit_required gate prevents done because no task/T2845 branch commit exists. noCommitEvidence not honored on submit/done path.
