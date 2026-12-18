#!/bin/bash
# PureScience headless 常驻服务 wrapper (zerolink 版)
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$HOME/.local/bin"
export HOME="/Users/totota"
# 加大 Node/V8 堆内存, 防止密集科学计算任务 OOM 导致会话中断
export NODE_OPTIONS="--max-old-space-size=8192"
# 脚本所在的仓库根（不是写死的某个克隆）：launchd 指向哪棵树，就跑哪棵树的 dev:headless。
SOURCE_PATH="${BASH_SOURCE[0]}"
while [[ -L "$SOURCE_PATH" ]]; do
  DIR="$(cd -P "$(dirname "$SOURCE_PATH")" && pwd)"
  SOURCE_PATH="$(readlink "$SOURCE_PATH")"
  [[ "$SOURCE_PATH" != /* ]] && SOURCE_PATH="$DIR/$SOURCE_PATH"
done
ROOT="$(cd -P "$(dirname "$SOURCE_PATH")/.." && pwd)"
cd "$ROOT"
mkdir -p "$ROOT/logs"
exec npm run dev:headless >> "$ROOT/logs/headless.out.log" 2>&1
