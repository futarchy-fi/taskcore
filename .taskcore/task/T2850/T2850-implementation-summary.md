# T2850 Implementation Summary

## What changed

- Managed-repo tasks now default to inline evidence under `.taskcore/<fleet>/T{id}`.
- Repo-less tasks continue to default to external journal storage.
- `task create` and `task do` now accept `--evidence-mode inline|external` so exceptional repos can opt back into external evidence explicitly.
- Added inline-evidence migration tooling:
  - reusable module: `middle/evidence-migration.ts`
  - CLI wrapper: `scripts/migrate-inline-evidence.ts`
- Updated task CLI docs to reflect inline evidence as the managed-repo default and `Evidence:` as the primary workspace path.

## Files changed

- `middle/config.ts`
- `middle/taskspace.ts`
- `core/cli/task.ts`
- `package.json`
- `docs/task-cli-spec.md`
- `middle/evidence-migration.ts`
- `scripts/migrate-inline-evidence.ts`
- `core/test/task-cli.test.ts`
- `middle/test/http.test.ts`
- `middle/test/prompt.test.ts`
- `middle/test/finalize.test.ts`
- `middle/test/evidence-migration.test.ts`

## Verification

- `npx tsx --test --test-concurrency=1 core/test/task-cli.test.ts`
- `npx tsx --test --test-concurrency=1 middle/test/http.test.ts middle/test/prompt.test.ts middle/test/finalize.test.ts middle/test/evidence-migration.test.ts`
- `npm run typecheck`

## Notes

- `/tmp/code-T2850-clean` uses a local `node_modules` symlink to `/home/kelvin/.openclaw/workspace/core/node_modules` for verification only. That symlink is not part of the tracked diff.
