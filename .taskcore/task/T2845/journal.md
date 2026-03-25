# T2845 Journal


## 2026-03-25T00:51:20.580Z
## Post-completion analysis of T2845

All 5 original children completed successfully (T2846-T2850). Code is deployed to taskcore-live and running in production. Inline evidence directories (.taskcore/) are being created. Commit enforcement is active.

### Issues discovered during review

1. **CLI missing .task context file (T2907 blocker)**: Agent working on T2907 committed code (8cc15a6) on branch task/T2907 in worktree /tmp/taskcore-worktrees/code-T2907, but `task submit` failed with commit_required. Root cause: no .task/context.json exists in the worktree, so the CLI cannot resolve the repo path to detect the commit. The claim/worktree provisioning from T2848 is not creating the context file, or it was cleaned up.

2. **Parent phase advances to execution instead of analysis after children complete**: T2845 itself ended up in execution.ready after all children finished. The correct behavior per the state machine design is analysis.ready — the parent should re-analyze after children complete, not jump to execution. The children_complete transition in the middle layer is targeting the wrong phase.

3. **CLI lacks --no-commit and too_complex/approach_not_viable flags on submit**: The CLI `task submit` command does not support `--no-commit` (the escape hatch from our design). Also, there is no CLI command to transition from execution back to analysis when an agent realizes the approach is not viable — this had to be done via raw API event injection. The CLI should expose `task escalate` or similar for execution.active -> analysis.ready transitions.

4. **State machine drift**: The PHASE_TRANSITION_TABLE in validator.ts correctly includes execution.active -> analysis.ready (too_complex, approach_not_viable) and review.active -> analysis.ready (wrong_approach, needs_redecomp), but the middle layer's applyChangesRequestedTransition sends review -> execution instead of review -> analysis. The transition table and the middle layer are out of sync.
