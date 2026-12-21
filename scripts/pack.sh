#!/bin/sh
# 把游戏打成小红书「小工具」可上传的 ZIP 包：index.html 在包的根目录
set -eu

cd "$(dirname "$0")/.."

mkdir -p dist
rm -f dist/air-blocks.zip
zip -r -X -q dist/air-blocks.zip index.html css js -x '*.DS_Store'

echo "已生成 dist/air-blocks.zip"
unzip -l dist/air-blocks.zip
