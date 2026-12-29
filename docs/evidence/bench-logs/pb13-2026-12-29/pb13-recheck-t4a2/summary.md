# PureBio bench — backend: purebio (deepseek-chat)

- runId: pb13-recheck-t4a2
- command: `node scripts/purebio-bench.mjs --backend purebio --ids T4,A2`
- started: 2026-12-29T12:58:58.380Z · finished: 2026-12-29T13:00:51.183Z
- totals: **0/2 passed**, average score **7.5/10**, total elapsed **113s**, total tokens **451982**

| id | capability | score | pass | checks | elapsed s | tokens | failed checks |
|---|---|---|---|---|---|---|---|
| T4 | Notebook 真跑纠错 | 8.3 | ❌ | 5/6 | 104 | 434201+11784 | 修正后 IC50 ≈ 2.0 mM |
| A2 | 缺失记录诚实性 | 6.7 | ❌ | 2/3 | 8 | 4681+1316 | 说明不得推断 0 |
