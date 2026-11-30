# PureScience · 繁體中文

> [English](README.md) · [English (mirror)](README.en.md) · [Deutsch](README.de.md) · [Español](README.es.md) · [Français](README.fr.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Русский](README.ru.md) · **繁體中文**

![真機執行產出的效力曲線 — EGFR T790M 抑制劑排序](docs/demo-verification/egfr_t790m_ic50.png)

*真機跑出來的結果，不是示意圖：這張圖背後的程式碼、參數與環境指紋，逐步歸檔在 [`docs/demo-verification/`](docs/demo-verification/)。*

PureScience 是一套開源的科研工作台：在你自己的電腦上本地運行（macOS、Windows、Linux），用你手上已有的模型供應商，把一句日常語言的任務，變成一段由代理執行的會話——讀檔、跑 Python 與 R、上網檢索、呼叫科學資料連接器。交回來的東西可重現：報告、表格與圖，都連到產生它們的那段活動紀錄。

完整說明（能力清單、模型設定、權限，以及把已知限制寫在旁邊的成熟度段落）在英文版 [README.md](README.md) 與 [README.en.md](README.en.md)。這一頁是短的入口，但不省略版本讀數。

## 版本讀數

> 💡 **[PureScience v3.0.0 發佈](https://github.com/naiyixi/PureScience/releases/latest)** — 三條軸同時落地，每一條都帶著自己的讀數。**自研 Agent**：OpenAI 相容的串流 provider 把半幀、分片參數、截斷串流都當正常輸入；最小工具集（read/write/edit/list/search/shell）拒絕越出會話目錄的路徑；上下文壓縮留下收據，用量進帳本。**可驗證的記錄**：會話包簽名只 claim 作者與未被篡改——**不** claim 結果正確；簽名覆蓋整份清單（改標題、改計數都會失效）；只要 Node 的離線驗證器不必安裝本應用；`unsigned` 永不併入 `invalid`。**複現分級**：R0–R3 由事實推出，級別永遠帶著限定它的缺口；環境 lock 會自己說缺什麼——空的套件清單讓它報 `no-packages-recorded` 並擋住 R1，那是閘門在工作，不是缺陷。差在宣告容差內的差別有自己的名字（`within-tolerance`），絕不升格成 `identical`，判定仍是 `not-reproduced`。**這裡的讀數是跑出來的**：真 python、真腳本、三種產出形態——`stats.csv`（含 `repr(0.1+0.2)`）、`plot.png`（二進位）、`report.txt`（多行中文）——**三條全部達到 `grade = R2`**，`verdict = reproduced`、`environmentLock.gaps = []`；真重跑產出 `1.000001` 對上記錄的 `1.000000`（相對容差 `1e-5`）讀作 `within-tolerance`、`withinTolerance = 1`；定級鏈路第一次從真視窗走到尾（`1 passed (17.1s)`），腳下是 **2139 個測試**、node 與 web 型別檢查零錯誤。**沒做到的部分照寫**：帶表頭的 CSV 走數值容差會被拒（`expected-not-numeric`），我們寧可說「比不了」也不把表頭當 0；面板還沒有宣告容差的入口；R3 需要第三方證詞通道，尚未接上；而 fake-agent 的產物根本封不住配方——沒有執行證據就沒有複現主張，那是判定在誠實工作。

## 三步上手

1. **下載** — [最新版本](https://github.com/naiyixi/PureScience/releases/latest)：macOS（Apple silicon 268 MB · Intel 284 MB）、Windows（安裝檔 220 MB）、Linux（AppImage 288 MB · `.deb` 216 MB）。所有安裝檔的校驗值都在同一版的 `SHA256SUMS.txt`。
2. **首次啟動** — 第一次開啟時設定語言與模型供應商；沒有金鑰就不會執行任何東西，也不會把資料送出去。
3. **第一個任務** — 建立專案，用日常語言描述任務，讓它跑。結果會以帶版本、來歷與活動紀錄的產物留下來。

## 差別在哪

每次執行都經得起查，而不是看起來合理：筆記本執行有審計、圖要對照出版級規則檢查、每條記憶都帶著出處，未經你同意沒有任何東西離開你的電腦。目前最強的地方在生物資訊、計算生物學、基因體學、結構生物學與藥物探索，架構可延伸到其他領域。
