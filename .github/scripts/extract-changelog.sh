#!/usr/bin/env bash
# 从 CHANGELOG.realysy.md 提取某个 tag 相对上一个 tag 的变更。
#
# CHANGELOG.realysy.md 是持续更新的全量工作记录，没有按版本分段，
# 因此发布说明直接用相邻两个 tag 之间该文件的 diff（取新增行）。
#
# 用法:
#   bash .github/scripts/extract-changelog.sh [file] [tag]
#
# 示例:
#   bash .github/scripts/extract-changelog.sh CHANGELOG.realysy.md v1.4.8
#   bash .github/scripts/extract-changelog.sh CHANGELOG.realysy.md 1.4.8
#
# tag 不存在时按 HEAD 处理（方便手动触发时基于当前分支生成说明）。
set -euo pipefail

FILE="${1:-CHANGELOG.realysy.md}"
TAG="${2:-}"
if [ -z "$TAG" ]; then
  TAG="$(git describe --tags --exact-match 2>/dev/null || echo HEAD)"
fi

if [ ! -f "$FILE" ]; then
  echo "找不到 $FILE，无法生成发布说明。" >&2
  exit 2
fi

if git rev-parse -q --verify "refs/tags/$TAG" >/dev/null 2>&1; then
  TARGET="$TAG"
else
  TARGET="HEAD"
fi

# 找当前 tag 之前最近的一个 tag；没有就输出整份文件
PREV="$(git describe --tags --abbrev=0 "${TARGET}^" 2>/dev/null || true)"

if [ -z "$PREV" ]; then
  cat "$FILE"
  exit 0
fi

# 只取新增行，去掉 diff 头；这些行本身就是 Markdown，可直接放进 Release。
ADDED="$(
  git diff --no-color --unified=0 "$PREV" "$TARGET" -- "$FILE" |
    awk '/^\+\+\+/ { next } /^\+/ { sub(/^\+/, ""); print }'
)"

if [ -n "$ADDED" ]; then
  printf '%s\n' "$ADDED"
else
  echo "本版本 \`$FILE\` 无新增内容（$PREV → $TARGET）。"
fi
