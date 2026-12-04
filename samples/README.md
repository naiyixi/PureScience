# 分析样例

三个能真跑的样例，用来回答一个问题：**一份分析记录里的数字，换台机器能不能原样重算出来。**

| 目录 | 分析 | 数据来源（真实、随包分发） |
| --- | --- | --- |
| `descriptive-stats/` | 描述统计 + 单因素方差 + 两两 Welch t（BH） | Fisher 1936 iris（scikit-learn `datasets/data/iris.csv`） |
| `differential-expression/` | 两组逐特征差异（Wilcoxon + BH + 效应量） | Street 1993 WDBC（scikit-learn `datasets/data/breast_cancer.csv`） |
| `survival-analysis/` | KM 中位生存 + log-rank + Cox | NCCTG 肺癌队列（lifelines `datasets/lung.csv`） |

三份数据都**随依赖包分发**，所以样例不需要联网：环境装好，样例就能跑。数据文件原样复制到各目录的
`data/`，没有二次加工 —— `data/` 下的字节就是包里那一份。

## 怎么跑

每个目录一条命令，用一个装了解析栈的隔离环境（本机是 `default-python`）：

```bash
cd samples/descriptive-stats && /path/to/env/bin/python analysis.py
```

脚本只读 `data/`、只写 `outputs/`，不联网、不用随机数、不带时间戳 —— 同样的输入必然得到同样的读数。

## 样例与「复现分级」的关系（别读成更强）

样例本身只证明**分析能跑、读数长什么样**。R1「照这份记录能重建环境」由应用判定，依据是导出那份
环境 lock 里有没有欠账，不是这几个脚本的退出码。样例的作用是给那条判定提供**真的产物**去比对：

- 描述统计：`outputs/descriptive.json`（每组的 n/均值/标准差/中位数/IQR/95% CI、ANOVA、两两比较）
- 差异表达：`outputs/differential.csv`（30 个特征的均值、log2 比值、秩双序列相关、p、BH q）
- 生存分析：`outputs/survival.json`（KM 中位与 365 天生存率及 CI、log-rank、Cox HR/c-index）

## 边界

- `differential-expression` 的「差异」是两组间逐特征的秩和检验，**不是** RNA-seq 的负二项模型；
  方法写在脚本与读数里，避免被当成 DESeq2 的结论。
- 三个样例都对**同一份输入**做重算；「另一台机器上重算也一致」（R3）不在样例的举证范围内。
