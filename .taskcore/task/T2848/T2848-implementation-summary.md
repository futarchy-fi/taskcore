# T2848 Inline Evidence Summary

This branch completes the claim/prompt/CLI cutover to inline evidence paths for managed repos.

- Runtime context now lives in `.task/context.json`.
- Durable evidence paths are exposed as `evidencePath` / `evidenceWorktree`.
- Work prompts now direct agents to `.taskcore/<fleet>/T{id}/`.
- The focused verification suite and `npm run typecheck` passed on this branch.
