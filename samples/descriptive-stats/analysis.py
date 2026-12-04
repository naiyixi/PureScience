"""描述统计样例：iris 的三个物种、每株的瓣长/萼宽。

数据是 Fisher (1936) 的原始测量（150 行、4 个测量字段 + species），由 scikit-learn 随包分发，
这里原样复制到 `data/iris-raw.csv`，所以断网也能跑。

跑法（环境 `default-python`，lock 100% 命中本机缓存）：

    python analysis.py --data data/iris.csv --out outputs

输出：`outputs/descriptive.json`（读数）+ `outputs/group-means.csv`（表）。
读数里每个数字都能从 `data/iris.csv` 复算，没有随机数、没有时间戳。
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import stats


def describe(series: pd.Series) -> dict[str, float]:
    values = series.to_numpy(dtype=float)
    n = int(values.size)
    mean = float(values.mean())
    sd = float(values.std(ddof=1))
    half = float(stats.t.ppf(0.975, n - 1) * sd / np.sqrt(n))
    return {
        "n": n,
        "mean": round(mean, 4),
        "sd": round(sd, 4),
        "median": round(float(np.median(values)), 4),
        "iqr": round(float(np.percentile(values, 75) - np.percentile(values, 25)), 4),
        "ci95_low": round(mean - half, 4),
        "ci95_high": round(mean + half, 4),
    }


def bh(pvalues: list[float]) -> list[float]:
    order = np.argsort(pvalues)
    ranked = np.asarray(pvalues, dtype=float)[order]
    m = ranked.size
    adjusted = ranked * m / (np.arange(1, m + 1))
    adjusted = np.minimum.accumulate(adjusted[::-1])[::-1]
    out = np.empty(m)
    out[order] = np.clip(adjusted, 0.0, 1.0)
    return [round(float(v), 6) for v in out]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", default="data/iris-raw.csv")
    parser.add_argument("--out", default="outputs")
    args = parser.parse_args()

    # sklearn 随包分发的 iris.csv 没有表头，第一行是「样本数,特征数,三个类名」，随后是
    # 「萼长,萼宽,瓣长,瓣宽,类下标」。原样保留这份文件（不派生第二份），解析规则放这里。
    raw = pd.read_csv(args.data, header=None, skiprows=1)
    species_names = ["setosa", "versicolor", "virginica"]
    frame = raw.iloc[:, :4]
    frame.columns = ["sepal_length", "sepal_width", "petal_length", "petal_width"]
    frame["species"] = raw.iloc[:, 4].astype(int).map(dict(enumerate(species_names)))
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    species = sorted(frame["species"].unique())

    # 1) 每个物种的花瓣长度与萼片宽度
    readings: dict[str, dict[str, dict[str, float]]] = {}
    for name in species:
        rows = frame[frame["species"] == name]
        readings[name] = {
            "petal_length": describe(rows["petal_length"]),
            "sepal_width": describe(rows["sepal_width"]),
        }

    # 2) 三组瓣长的单因素方差分析
    groups = [frame.loc[frame["species"] == name, "petal_length"].to_numpy() for name in species]
    f_stat, anova_p = stats.f_oneway(*groups)

    # 3) 两两 Welch t 检验 + BH 校正（三个比较）
    pairs = [(species[i], species[j]) for i in range(len(species)) for j in range(i + 1, len(species))]
    raw = []
    detail = []
    for left, right in pairs:
        a = frame.loc[frame["species"] == left, "petal_length"].to_numpy()
        b = frame.loc[frame["species"] == right, "petal_length"].to_numpy()
        t_stat, p_value = stats.ttest_ind(a, b, equal_var=False)
        raw.append(float(p_value))
        detail.append(
            {
                "pair": f"{left} vs {right}",
                "mean_left": round(float(a.mean()), 4),
                "mean_right": round(float(b.mean()), 4),
                "difference": round(float(a.mean() - b.mean()), 4),
                "t": round(float(t_stat), 4),
                "p": round(float(p_value), 12),
            }
        )
    for row, q_value in zip(detail, bh(raw), strict=True):
        row["q_bh"] = q_value

    # 4) 交叉表：供人眼核对分组规模
    counts = frame["species"].value_counts().sort_index().to_dict()

    frame.groupby("species")[["petal_length", "sepal_width"]].mean().round(4).to_csv(
        out / "group-means.csv"
    )

    payload = {
        "sample": "descriptive-stats",
        "dataset": {"file": "data/iris-raw.csv", "rows": int(len(frame)), "groups": counts},
        "per_group": readings,
        "anova": {"f": round(float(f_stat), 4), "p": round(float(anova_p), 12)},
        "pairwise": detail,
    }
    (out / "descriptive.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(payload, ensure_ascii=False))


if __name__ == "__main__":
    main()
