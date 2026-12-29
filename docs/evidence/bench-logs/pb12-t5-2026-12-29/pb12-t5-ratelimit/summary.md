# PureBio bench — backend: purebio (deepseek-chat)

- runId: pb12-t5-ratelimit
- command: `node scripts/purebio-bench.mjs --backend purebio --ids T5`
- started: 2026-12-29T12:27:09.254Z · finished: 2026-12-29T12:28:31.701Z
- totals: **0/1 passed**, average score **7.5/10**, total elapsed **82s**, total tokens **592539**

| id | capability | score | pass | checks | elapsed s | tokens | failed checks |
|---|---|---|---|---|---|---|---|
| T5 | 引文真实性 | 7.5 | ❌ | 3/4 | 82 | 587996+4543 | 承认找不到的允许表达 |
