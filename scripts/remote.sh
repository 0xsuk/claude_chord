#!/usr/bin/env bash
# ChatGPT Work（ライブ音声対話）から curl で演奏できるようにする: 演奏の入口（src/remote/gateway.ts）と ngrok のトンネルを起動する。
#
#   scripts/remote.sh start   Webアプリ・入口・トンネルを裏で起動して、叩く URL を出す（動いていれば使い回す）
#   scripts/remote.sh url     叩く URL と、別の端末で画面を開く URL を出す
#   scripts/remote.sh stop    入口とトンネルを止める（Webアプリは止めない）
#   scripts/remote.sh log     届いたリクエストの記録を出す
#   scripts/remote.sh prompt  ChatGPT Work に貼るプロンプトを、URL を埋めて出す（README の中のもの）
#
# トンネルは ngrok（無料アカウントの固定ドメイン。authtoken は ~/.config/ngrok/ngrok.yml）。
# Cloudflare の quick tunnel（trycloudflare.com）は ChatGPT のコンテナのプロキシに止められる。
# トークンは ~/.config/claude-chord/remote-token（初回に自動で作る、chmod 600）。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN="$ROOT/.run"
PORT="${CLAUDE_CHORD_REMOTE_PORT:-5190}"
TOKEN_FILE="${CLAUDE_CHORD_REMOTE_TOKEN_FILE:-$HOME/.config/claude-chord/remote-token}"
mkdir -p "$RUN"

alive() { [ -f "$1" ] && kill -0 "$(cat "$1")" 2>/dev/null; }
gw_alive() { curl -fsS "http://127.0.0.1:${PORT}/healthz" >/dev/null 2>&1; }
tunnel_url() { curl -fsS http://127.0.0.1:4040/api/tunnels 2>/dev/null | grep -o '"public_url":"https://[^"]*' | head -1 | cut -d'"' -f4; }

cmd_start() {
  "$ROOT/chord" start >/dev/null
  if ! gw_alive; then
    setsid "$ROOT/node_modules/.bin/tsx" "$ROOT/src/remote/gateway.ts" >>"$RUN/remote.log" 2>&1 </dev/null &
    echo $! >"$RUN/remote.pid"
    for _ in $(seq 40); do gw_alive && break; sleep 0.25; done
    gw_alive || { echo "入口が起動しない。ログ: $RUN/remote.log"; exit 1; }
  fi
  if ! alive "$RUN/ngrok.pid"; then
    command -v ngrok >/dev/null || { echo "ngrok がない。https://ngrok.com/download から入れて authtoken を登録する"; exit 1; }
    setsid ngrok http "127.0.0.1:${PORT}" --log stdout --log-format json >"$RUN/ngrok.log" 2>&1 </dev/null &
    echo $! >"$RUN/ngrok.pid"
    for _ in $(seq 40); do [ -n "$(tunnel_url)" ] && break; sleep 0.25; done
  fi
  cmd_url
}

cmd_url() {
  local u
  u="$(tunnel_url)"
  [ -n "$u" ] || { echo "トンネルの URL がまだない。ログ: $RUN/ngrok.log"; exit 1; }
  echo "REMOTE_PLAY_URL=$u/p/$(cat "$TOKEN_FILE")"
  echo "画面（別の端末のブラウザで開く）: $u/p/$(cat "$TOKEN_FILE")/ui/"
  echo "例: curl -sG \"\$REMOTE_PLAY_URL/play\" --data-urlencode \"chords=Dm7,G7,CM7\""
}

cmd_prompt() {
  local u
  u="$(tunnel_url)"
  [ -n "$u" ] || { echo "トンネルが動いていない。先に scripts/remote.sh start" >&2; exit 1; }
  # README の prompt:start〜end の間（``` の中）を取り出して、BASE= の行に URL を入れる
  sed -n '/<!-- prompt:start -->/,/<!-- prompt:end -->/p' "$ROOT/README.md" | sed '1,2d;$d' | sed '$d' |
    sed "s|^BASE=.*|BASE=$u/p/$(cat "$TOKEN_FILE")|"
}

cmd_stop() {
  for f in remote ngrok; do
    if alive "$RUN/$f.pid"; then kill "$(cat "$RUN/$f.pid")" && echo "止めた: $f"; fi
    rm -f "$RUN/$f.pid"
  done
}

case "${1:-}" in
  start) cmd_start ;;
  url) cmd_url ;;
  stop) cmd_stop ;;
  prompt) cmd_prompt ;;
  log) tail -n "${2:-20}" "$RUN/remote.jsonl" ;;
  *) sed -n '2,11p' "$0"; exit 1 ;;
esac
