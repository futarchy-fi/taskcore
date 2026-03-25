# T2845 Post-Completion Analysis

All 5 original children completed (T2846-T2850). Code deployed to taskcore-live. Four bugs found during review:

1. **.task context file missing**: claim/worktree provisioning doesn't create .task/context.json, causing CLI submit to fail with commit_required even with real commits (blocked T2907)
2. **Parent phase advances to execution instead of analysis after children_complete**: middle layer emits wrong target phase
3. **CLI missing --no-commit flag and execution->analysis escalation**: flag not wired in cmdSubmit, no CLI command for too_complex/approach_not_viable transitions
4. **State machine drift**: applyChangesRequestedTransition sends review->execution instead of review->analysis, contradicting PHASE_TRANSITION_TABLE

Decomposing into 4 fix tasks.
