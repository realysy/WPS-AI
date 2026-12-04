#!/usr/bin/env bash
# 从全量 CHANGELOG.md 中提取指定版本的发布说明。
#
# 用法:
#   bash .github/scripts/extract-changelog.sh CHANGELOG.md 1.4.8
#
# 输出:
#   stdout 打印 "## v1.4.8 ..." 到下一个一级版本标题之间的内容。
#   找不到对应版本时输出一段回退文案（退出码仍为 0）。
set -euo pipefail

CHANGELOG="${1:-CHANGELOG.md}"
VERSION="${2:-}"

if [ -z "$VERSION" ]; then
  echo "用法: $0 <changelog> <version>" >&2
  exit 2
fi

# 允许传入 v1.4.8 或 1.4.8
VERSION="${VERSION#v}"

if [ ! -f "$CHANGELOG" ]; then
  echo "找不到 changelog: $CHANGELOG" >&2
  exit 2
fi

TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT

# 全量 changelog 按 "## vX.Y.Z" 分段，只取匹配当前 tag 的那一段。
# 标题里可能带 "（开发中）" 等后缀，因此只比较标题开头的版本号。
awk -v ver="$VERSION" '
  /^##[[:space:]]/ {
    if (capture) exit
    line = $0
    sub(/^##[[:space:]]+/, "", line)
    sub(/^v/, "", line)
    if (match(line, /^[0-9]+(\.[0-9]+)*/) && substr(line, 1, RLENGTH) == ver) {
      capture = 1
    }
  }
  capture { print }
' "$CHANGELOG" > "$TMP"

if [ -s "$TMP" ]; then
  # 去掉末尾空行，保留段落内的空行
  awk 'NF { last = NR } { line[NR] = $0 } END { for (i = 1; i <= last; i++) print line[i] }' "$TMP"
else
  cat <<EOF
## v$VERSION

本版本暂无独立更新说明，详见 [CHANGELOG.md](CHANGELOG.md)。
EOF
fi
