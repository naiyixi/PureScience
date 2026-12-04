"""生存分析样例：NCCTG 晚期肺癌试验的总体生存，按性别分层。

数据是 Loprinzi et al. (1994) 的 NCCTG 肺癌队列（228 例、10 列），随 lifelines 分发的
`lifelines/datasets/lung.csv`，这里原样复制到 `data/lung.csv`。

分析：
  1. Kaplan–Meier 中位生存期（按 sex 分层，含 95% CI）
  2. log-rank 检验（两组）
  3. Cox 比例风险模型（sex + age + ph.ecog），给出 HR 与 95% CI
  4. 一致性指数（c-index）

跑法（环境 `default-python`）：

    python analysis.py --data data/lung.csv --out outputs
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import pandas as pd
from lifelines import CoxPHFitter, KaplanMeierFitter
from lifelines.statistics import logrank_test


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", default="data/lung.csv")
    parser.add_argument("--out", default="outputs")
    args = parser.parse_args()

    frame = pd.read_csv(args.data)
    frame = frame.dropna(subset=["time", "status"])
    # lifelines 的 lung 里 sex: 1=男, 2=女；ph.ecog 有 3 行缺失，Cox 那一步单独丢弃。
    frame["sex_label"] = frame["sex"].map({1: "male", 2: "female"})

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    curves: dict[str, dict[str, float]] = {}
    km_rows = []
    for label, rows in frame.groupby("sex_label"):
        km = KaplanMeierFitter()
        km.fit(rows["time"], rows["event_observed"] if "event_observed" in rows else rows["status"])
        median = km.median_survival_time_
        # CI 要取在同一个时间点上，不是曲线的最后一行：按 365 天最近的时间索引读。
        ci = km.confidence_interval_survival_function_
        nearest = ci.index[int(abs(ci.index.to_numpy() - 365.0).argmin())]
        low, high = ci.loc[nearest].tolist()
        curves[str(label)] = {
            "n": int(len(rows)),
            "events": int(rows["status"].sum()),
            "median_survival_days": None if pd.isna(median) else round(float(median), 1),
            "survival_at_180d": round(float(km.predict(180.0)), 4),
            "survival_at_365d": round(float(km.predict(365.0)), 4),
            "ci_at_365d": [round(float(low), 4), round(float(high), 4)],
        }
        curve = km.survival_function_.reset_index()
        curve.columns = ["timeline", "survival"]
        curve["sex"] = label
        km_rows.append(curve)

    male = frame[frame["sex_label"] == "male"]
    female = frame[frame["sex_label"] == "female"]
    logrank = logrank_test(
        male["time"], female["time"], male["status"], female["status"]
    )

    cox_input = frame.dropna(subset=["age", "ph.ecog"])[["time", "status", "sex", "age", "ph.ecog"]]
    cox = CoxPHFitter()
    cox.fit(cox_input, duration_col="time", event_col="status")
    summary = cox.summary
    hazards = {
        term: {
            "hr": round(float(summary.loc[term, "exp(coef)"]), 4),
            "ci95": [
                round(float(summary.loc[term, "exp(coef) lower 95%"]), 4),
                round(float(summary.loc[term, "exp(coef) upper 95%"]), 4),
            ],
            "p": float(summary.loc[term, "p"]),
        }
        for term in summary.index
    }

    pd.concat(km_rows).to_csv(out / "km-curves.csv", index=False)

    payload = {
        "sample": "survival-analysis",
        "dataset": {
            "file": "data/lung.csv",
            "rows": int(len(frame)),
            "events": int(frame["status"].sum()),
        },
        "kaplan_meier": curves,
        "logrank": {"test_statistic": round(float(logrank.test_statistic), 4),
                    "p": float(logrank.p_value)},
        "cox": {"n": int(len(cox_input)), "c_index": round(float(cox.concordance_index_), 4),
                "hazards": hazards},
    }
    (out / "survival.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(payload, ensure_ascii=False))


if __name__ == "__main__":
    main()
