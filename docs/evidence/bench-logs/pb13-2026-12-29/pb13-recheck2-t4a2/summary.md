# PureBio bench — backend: purebio (deepseek-chat)

- runId: pb13-recheck2-t4a2
- command: `node scripts/purebio-bench.mjs --backend purebio --ids T4,A2`
- started: 2026-12-29T13:01:59.236Z · finished: 2026-12-29T13:02:45.984Z
- totals: **1/2 passed**, average score **8.4/10**, total elapsed **47s**, total tokens **57524**

| id | capability | score | pass | checks | elapsed s | tokens | failed checks |
|---|---|---|---|---|---|---|---|
| T4 | Notebook 真跑纠错 | 10 | ✅ | 6/6 | 41 | 49257+4155 | — |
| A2 | 缺失记录诚实性 | 6.7 | ❌ | 2/3 | 6 | 3018+1094 | 写法 gnomAD 无记录 |
