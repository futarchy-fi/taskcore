Implemented a regression test for the review-approval completion path.

- Added `status done without explicit stateRef derives managed review approval stateRef into TaskCompleted` to `middle/test/http.test.ts`.
- The test creates a managed-repo task, submits it for review with a real `stateRef`, advances the task branch afterward, approves it without sending a second `stateRef`, and asserts:
  - task terminal state is `done`
  - task `stateRef` still matches the submitted commit evidence, not the newer branch tip
  - `submittedStateRef` and `reviewDecisionStateRef` are preserved in metadata
  - the emitted `TaskCompleted` event carries the same `stateRef`

Verification:

- `npx tsx --test --test-concurrency=1 middle/test/http.test.ts`

Operational validation:

- Patched the live daemon checkout at `/home/kelvin/taskcore` so review approval derives a real task-branch `stateRef` when the request omits one.
- Validated with throwaway live task `T2853`: approval now emits `TaskCompleted.stateRef = { branch: "task/T2853", commit: "779f39f...", parentCommit: "e30e85c..." }` instead of the old `main/0000000` fallback.
