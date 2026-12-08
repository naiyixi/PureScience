# Benchmark subsets used for acceptance

These are **self-run subsets**, not official benchmark results. Every file here is paired with the raw
log of every model exchange that produced a number, and any number can be recomputed from the log
without spending tokens.

## `cmb-exam-test-choice-30.jsonl`

- **Source**: [FreedomIntelligence/CMB](https://github.com/FreedomIntelligence/CMB) — `CMB-Exam` test
  split (`data/CMB.zip` → `CMB/CMB-Exam/CMB-test/CMB-test-choice-question-merge.json`, joined with
  `data/CMB-test-choice-answer.json`). Downloaded 2026-12-08.
- **License**: Apache-2.0 (the source repository's `LICENSE`). Attribution: CMB, FreedomIntelligence.
- **What it is**: Chinese medical licensing / professional exam multiple-choice items. The source test
  split has 11,200 items; **9,999** are single-choice with an answer key and options — the other 1,201 are
  multi-choice or lack options and were excluded (they are not scored by this runner).
- **How this subset was chosen** (deterministic, no cherry-picking): single-choice items in source-file
  order, first **5 per `exam_type`** (医师考试 / 护理考试 / 药师考试 / 医技考试 / 专业知识考试 / 医学考研),
  then sorted by id → **30 items**. Items are de-identified exam questions: no patient data.
- **Digest**: `sha256 f2aa69da0f78023342aeb977d774eae6f08f88f1819a74e2c1e725769b2701f6`
- **Item shape**: `{id, exam_type, exam_class, exam_subject, question, options, answer}`.

## `pubmedqa-30.jsonl`

- **Source**: [pubmedqa/pubmedqa](https://github.com/pubmedqa/pubmedqa) — `data/ori_pqal.json` (1,000 items,
  downloaded 2026-12-08). **License**: MIT per that repository.
- **Subset rule**: deterministic and label-stratified — the first **10 items per `final_decision`**
  (`yes` / `no` / `maybe`) in file order → 30 items. PubMedQA's natural test distribution is heavily
  "yes"; stratifying on purpose makes the score *harder* than the benchmark's own distribution, so this
  number is **not** comparable to published PubMedQA accuracy.
- **Prompt shape**: question + concatenated contexts truncated to 4,000 characters with an explicit
  truncation marker, then `Is the answer yes, no, or maybe?`. Options are `A=yes, B=no, C=maybe`.
- **Result (2026-12-08, `deepseek-chat`, one run)**: **17/30 = 56.7 %** — per option: yes **10/10**,
  no **5/10**, maybe **2/10**. The model answers "yes" reliably and "maybe" almost never, which is the
  interesting part and the reason the per-option table is reported.
- Log: `docs/bench-runs/2026-12-08-pubmedqa-30.jsonl`.

## `mmlu-college-biology-30.jsonl`

- **Source**: MMLU (`cais/mmlu`, config `college_biology`, `test` split) read through the HuggingFace
  datasets-server rows API, 2026-12-08. **License**: MIT (MMLU).
- **Subset rule**: the first **30 rows** of that split, in dataset order.
- **Result (2026-12-08, `deepseek-chat`, one run)**: **29/30 = 96.7 %**.
- Log: `docs/bench-runs/2026-12-08-mmlu-college-biology-30.jsonl`.
- Caveat that belongs next to the number: college-level biology multiple choice is close to the ceiling
  for current frontier models, so a 30-item slice at 96.7 % mostly says "this subject is easy", not
  "the model is at 96.7 % on MMLU".

## Running it

```bash
PS_BENCH_BASE_URL=https://api.deepseek.com/v1 \
PS_BENCH_API_KEY=… \
PS_BENCH_MODEL=deepseek-chat \
node scripts/bench/public-benchmark-runner.mjs \
  --items benchmarks/cmb-exam-test-choice-30.jsonl \
  --bench cmb-exam-test-choice --limit 30 \
  --out /tmp/my-run.jsonl --summary /tmp/my-run.summary.json
```

- The prompt is fixed in the runner (`ANSWER: <letter>`, one line, no explanation) so runs are comparable.
- `temperature: 0`, `max_tokens: 64`.
- The log records, per item: the exact request body, the exact response body, HTTP status, latency, token
  usage, and the parsed answer.

## Recomputing a score from a log (no network, no tokens)

```bash
node scripts/bench/public-benchmark-runner.mjs --score-from docs/bench-runs/2026-12-08-cmb-exam-test-choice-30.jsonl
```

## Baseline on record (2026-12-08)

Model `deepseek-chat` via `api.deepseek.com/v1`, three consecutive runs of the same 30 items:

| run | log | score |
| --- | --- | --- |
| 1 | `docs/bench-runs/2026-12-08-cmb-exam-test-choice-30.jsonl` | 28/30 = **93.3 %** |
| 2 | `docs/bench-runs/2026-12-08-cmb-exam-test-choice-30-run2.jsonl` | 26/30 = **86.7 %** |
| 3 | `docs/bench-runs/2026-12-08-cmb-exam-test-choice-30-run3.jsonl` | 27/30 = **90.0 %** |

**The score is not a single number even at `temperature: 0`.** Two items flip between runs
(`cmb-03604`: B/C/C against expected B; `cmb-08006`: B/D/B against expected B); the other 28 are stable.
So the reproducible quantity is the **pipeline + the log**, and the reportable quantity is the
**range 26–28 / 30 (86.7–93.3 %)**, not one decimal.

## What a third party can and cannot reproduce

- **Can**: the same items (digest above), the same prompt, the same scoring rule, and a score recomputed
  from any log in `docs/bench-runs/` — exactly, with no model call.
- **Cannot**: expect a bit-identical score from a fresh run. With this provider the same 30 items moved
  86.7 → 93.3 % across runs. A different model will of course move more.
