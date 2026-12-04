"""差异表达样例：乳腺肿块细针穿刺的 30 个细胞核形态学测量，恶性 vs 良性。

数据是 Street, Wolberg & Mangasarian (1993) 的 WDBC（569 例、30 个特征），由 scikit-learn 随包
分发为 `sklearn/datasets/data/breast_cancer.csv`，这里原样复制到 `data/breast_cancer.csv`。

「差异表达」在这里是**两组间逐特征的差异检验**，不是 RNA-seq 的负二项模型：
每个特征做 Wilcoxon 秩和检验（不假设正态），用 Benjamini–Hochberg 控 FDR，并给出
log2(恶性均值 / 良性均值) 与秩双序列相关（效应量）。方法写在读数里，样本量也在读数里，
不拿它冒充 DESeq2。

跑法（环境 `default-python`）：

    python analysis.py --data data/breast_cancer.csv --out outputs
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import stats

# sklearn 的 breast_cancer 特征名（WDBC 原始 30 列，未取对数）。CSV 里没有表头，名字只能按序对上。
FEATURES = [
    "mean radius", "mean texture", "mean perimeter", "mean area", "mean smoothness",
    "mean compactness", "mean concavity", "mean concave points", "mean symmetry",
    "mean fractal dimension", "radius error", "texture error", "perimeter error",
    "area error", "smoothness error", "compactness error", "concavity error",
    "concave points error", "symmetry error", "fractal dimension error",
    "worst radius", "worst texture", "worst perimeter", "worst area",
    "worst smoothness", "worst compactness", "worst concavity",
    "worst concave points", "worst symmetry", "worst fractal dimension",
]
CLASSES = ["malignant", "benign"]


def bh(pvalues: list[float]) -> list[float]:
    order = np.argsort(pvalues)
    ranked = np.asarray(pvalues, dtype=float)[order]
    m = ranked.size
    adjusted = ranked * m / np.arange(1, m + 1)
    adjusted = np.minimum.accumulate(adjusted[::-1])[::-1]
    out = np.empty(m)
    out[order] = np.clip(adjusted, 0.0, 1.0)
    return [float(v) for v in out]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", default="data/breast_cancer.csv")
    parser.add_argument("--out", default="outputs")
    args = parser.parse_args()

    # 第一行是「样本数,特征数,类名1,类名2」，其后每行 = 30 个特征 + 类下标。
    raw = pd.read_csv(args.data, header=None, skiprows=1)
    frame = raw.iloc[:, : len(FEATURES)]
    frame.columns = FEATURES
    frame["class"] = raw.iloc[:, len(FEATURES)].astype(int).map(dict(enumerate(CLASSES)))

    malignant = frame[frame["class"] == "malignant"]
    benign = frame[frame["class"] == "benign"]

    raw_p: list[float] = []
    rows: list[dict[str, object]] = []
    for feature in FEATURES:
        a = malignant[feature].to_numpy(dtype=float)
        b = benign[feature].to_numpy(dtype=float)
        stat, p_value = stats.mannwhitneyu(a, b, alternative="two-sided")
        # 秩双序列相关：|r| = 1 表示完全可分，0 表示两组分布完全重叠。
        rank_biserial = 1.0 - 2.0 * stat / (len(a) * len(b))
        ratio = float(a.mean() / b.mean()) if b.mean() else float("inf")
        raw_p.append(float(p_value))
        rows.append(
            {
                "feature": feature,
                "mean_malignant": round(float(a.mean()), 4),
                "mean_benign": round(float(b.mean()), 4),
                "log2_ratio": round(float(np.log2(ratio)), 4),
                "rank_biserial": round(float(rank_biserial), 4),
                "p": float(p_value),
            }
        )

    for row, q_value in zip(rows, bh(raw_p), strict=True):
        row["q_bh"] = q_value
    rows.sort(key=lambda row: (row["q_bh"], -abs(float(row["rank_biserial"]))))

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    table = pd.DataFrame(rows)[
        ["feature", "mean_malignant", "mean_benign", "log2_ratio", "rank_biserial", "p", "q_bh"]
    ]
    table.to_csv(out / "differential.csv", index=False)

    significant = [row for row in rows if float(row["q_bh"]) < 0.05]
    payload = {
        "sample": "differential-expression",
        "dataset": {
            "file": "data/breast_cancer.csv",
            "rows": int(len(frame)),
            "groups": {name: int((frame["class"] == name).sum()) for name in CLASSES},
            "features": len(FEATURES),
        },
        "method": "Wilcoxon rank-sum + Benjamini-Hochberg (FDR), effect size = rank-biserial correlation",
        "significant_at_q_0_05": len(significant),
        "top": rows[:8],
    }
    (out / "differential.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(payload, ensure_ascii=False))


if __name__ == "__main__":
    main()
