#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
export PORT=8635
export YR_DEMO_DIR="$PWD/.local/linked"
url="http://127.0.0.1:$PORT"
preview="$url/dispatch.html?id=2"
if [[ ${1:-} == "link" ]]; then preview="$url/dispatch.html?tab=link"; fi
if [[ ${1:-} == "chat" ]]; then preview="$url/chat.html"; fi
if [[ ${1:-} == "rice" ]]; then preview="$url/chat.html?case=rice"; fi
ready() {
  curl -fsS "$url/api/info" 2>/dev/null | grep -q '"sandbox":true,"edition":"YR-LINK"'
}
if ready; then
  open "$preview"
  exit 0
fi
(
  for n in {1..24}; do
    sleep 0.5
    if ready; then open "$preview"; exit 0; fi
  done
) &
echo "决赛演示独立保存在 .local/linked，已关闭微信读取。可在联动页新开模拟会话。关闭此窗口可停止服务。"
exec python3 demo.py
