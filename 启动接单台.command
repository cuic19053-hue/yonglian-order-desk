#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
url="http://127.0.0.1:8631"
if curl -fsS "$url/api/products" 2>/dev/null | grep -q 'YL-0101'; then
  open "$url"
  exit 0
fi
(sleep 1; if curl -fsS "$url/api/products" 2>/dev/null | grep -q 'YL-0101'; then open "$url"; fi) &
echo "本地运行中，窗口关闭后服务停止。重新打开可继续使用已保存的草稿。"
exec python3 server.py
