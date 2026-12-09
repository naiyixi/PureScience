# PureScience — agent instructions

Electron + React + TypeScript desktop app for reproducible scientific records (notebooks, agent runs,
artifacts, reproduction grading). Node 22, npm, `electron-vite`, Playwright for both unit-adjacent and
window-level tests.

This file is the standing contract for any coding agent working here. Read it before touching code.

## 1. What "done" means here

A task is done when a **real run printed the number**, not when the code looks right.

- Every claimed capability needs a reading from a real surface: a Playwright window spec, a real cluster
  job, a real signed package. Unit tests do not close a capability item on their own.
- A skipped test is **not** a pass. Record it as `skip` with the reason. Never let "1 skipped" turn into "✓".
- Numbers come from tool output. Never write a plausible number you did not see.
- Every finished item gets `docs/evidence/<date>-<item>.md`: the command, the output, the reading, and —
  when something was not achieved — the exact hole, not a softer sentence.

## 2. Hard rules

1. **Measure first, then change.** Read the code path, record a reading, then patch. Never patch to make an
   assertion go green.
2. **Never delete a gap to get a green light.** A gap may only disappear because the evidence is genuinely
   there now.
3. **Do not change product behaviour to satisfy a test.** If a spec disagrees with the product, decide which
   one is wrong and say so in the commit.
4. **A claim in a document is a liability.** If you cannot reproduce it, downgrade it to ⚠️ with the reason.
5. **Do not fabricate fallbacks.** No invented API responses, no "assume success" branches.

## 3. Build, test, verify

```bash
npm install                      # Node 22; slow network: use registry.npmmirror.com
NODE_OPTIONS=--max-old-space-size=8192 npm run typecheck:node    # else tsc aborts
npm run typecheck:web
npx vitest run <dir>
npx eslint --no-cache <paths>

npm run build:e2e                # REQUIRED before any Playwright window spec
npx playwright test e2e/certification/<name>.spec.ts
```

Pitfalls that have already cost whole rounds:

- **Electron e2e launches the built bundle, not the sources.** A stale `out/main` makes "the new code is not
  wired" and "the new code was never built" look identical. Check `out/` timestamps before debugging.
- `typecheck:node` needs the memory flag above; without it tsc is killed.
- The app keeps **two runtime roots**: `<storage>/runtime` and `<storage>/PureScience-DEV/runtime`. A spec that
  binds a kernel to an interpreter outside both leaves the isolated replay measuring an empty environment.
- Long certification specs run 1–5 minutes; run them in the background and grep the log rather than blocking.

## 4. Release red lines (3.2.x train)

1. CHANGELOG / `package.json`(+lock) / both README banners byte-identical (`node scripts/check-readme-sync.mjs`).
2. `main` and the tag go out in the same push.
3. macOS: Developer ID + notarisation + staple; read the notary job's own log.
4. After releasing, read back `feed/latest*.yml` — the version there must be the new version.
5. Release is done when the assets match: `draft=false`, four platforms, `SHA256SUMS.txt` equal to the record.
6. CI: only the whole run for the current HEAD counts. Never re-run a single job (duplicate artifacts break
   publishing). A `cancelled` job with `steps=0` never ran and may be re-run as part of the whole run.
7. Never delete a tag that has a Release page.
8. Run `bash scripts/pre-push-checks.sh` and clear every finding before pushing.

## 5. Where the state lives

| File | What it answers |
| --- | --- |
| `docs/plan-2026-11-28-three-axis-release-train.md` | The 24-item schedule, the 3.2.x waves, the red lines |
| `docs/evidence/2026-12-08-remaining-p-audit.md` | Which items have a real reading, and which do not |
| `docs/evidence/*.md` | One record per closed item: command + output + reading |
| `docs/release-checklist.md` | The 17-step release gate |
| `docs/capability-ledger.{md,json}` | Accepted / not accepted / known limits |

Open at the last handoff (2026-12-08): 3.2.0 is **not released** (working version 3.1.1). Blocked on the
environment, not on code: K8s backend (no container runtime on the dev machine), HF Jobs (no token),
offline install + real upgrade (needs a signed higher-version package), third-party re-run of the Chinese
clinical benchmark. Product decision outstanding: the `declaredComparison` path, without which reproduction
grade R2 is unreachable for every user (see `docs/evidence/2026-12-08-p11r2-bytes-match-gap.md`).

## 6. Working style

- One item at a time; commit each with a message that names the reading, not just the change.
- Keep the diff narrow. Do not reformat files you did not have to touch.
- If two attempts fail the same way, stop and diagnose the environment instead of retrying.
- Write comments that explain **why**, especially where a choice prevents a future misdiagnosis.
