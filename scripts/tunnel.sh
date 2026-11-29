#!/usr/bin/env bash
# ChatGPT から演奏できるようにする: MCP サーバーと OpenAI 公式 tunnel-client を起動する。
#
#   scripts/tunnel.sh install   tunnel-client を GitHub の公式リリースから .run/bin に入れる（SHA256 を照合）
#   scripts/tunnel.sh setup     プロファイルを作って doctor で確認する
#   scripts/tunnel.sh run       Webアプリ・MCP サーバーを裏で起動し、tunnel-client を前面で動かす（Ctrl-C で止まる）
#   scripts/tunnel.sh mcp       MCP サーバーだけ前面で起動する（ローカル確認用）
#
# 秘密情報はリポジトリに置かない。~/.config/claude-chord/tunnel.env（chmod 600）に書く:
#   CONTROL_PLANE_TUNNEL_ID=tunnel_...
#   CONTROL_PLANE_API_KEY=sk-...     # Runtime API key（Tunnels Read + Use）。Admin key は入れない
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BIN="$ROOT/.run/bin/tunnel-client"
VERSION="${TUNNEL_CLIENT_VERSION:-v0.0.21}"
ENV_FILE="${CLAUDE_CHORD_TUNNEL_ENV:-$HOME/.config/claude-chord/tunnel.env}"
export TUNNEL_CLIENT_PROFILE_DIR="$ROOT/.run/tunnel-profiles"
PROFILE=claude-chord
MCP_PORT="${CLAUDE_CHORD_MCP_PORT:-5180}"
HEALTH_ADDR="127.0.0.1:5181"

load_env() {
  if [ -f "$ENV_FILE" ]; then
    if [ "$(stat -c %a "$ENV_FILE")" != "600" ]; then
      echo "注意: $ENV_FILE の権限が $(stat -c %a "$ENV_FILE")。chmod 600 にする" >&2
    fi
    set -a
    # shellcheck disable=SC1090
    . "$ENV_FILE"
    set +a
  fi
  : "${CONTROL_PLANE_TUNNEL_ID:?CONTROL_PLANE_TUNNEL_ID がない（$ENV_FILE に書く）}"
  : "${CONTROL_PLANE_API_KEY:?CONTROL_PLANE_API_KEY がない（$ENV_FILE に書く）}"
}

cmd_install() {
  local os=linux arch
  case "$(uname -m)" in x86_64) arch=amd64 ;; aarch64 | arm64) arch=arm64 ;; *) echo "未対応のCPU: $(uname -m)"; exit 1 ;; esac
  local zip="tunnel-client-${VERSION}-${os}-${arch}.zip" tmp
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' RETURN
  gh release download "$VERSION" -R openai/tunnel-client -p "$zip" -p SHA256SUMS.txt -D "$tmp"
  (cd "$tmp" && grep " ${zip}\$" SHA256SUMS.txt | sha256sum -c -)
  unzip -q "$tmp/$zip" -d "$tmp/x"
  mkdir -p "$(dirname "$BIN")"
  install -m 755 "$tmp/x/tunnel-client" "$BIN"
  "$BIN" --version
}

cmd_setup() {
  [ -x "$BIN" ] || cmd_install
  load_env
  # プロファイルにはトンネルIDと「キーは環境変数から読む」という参照だけが入る。キーそのものは書かない
  "$BIN" init --sample sample_mcp_remote_no_auth --profile "$PROFILE" --force \
    --tunnel-id "$CONTROL_PLANE_TUNNEL_ID" \
    --mcp-server-url "http://127.0.0.1:${MCP_PORT}/mcp" \
    --health-listen-addr "$HEALTH_ADDR" >/dev/null
  start_mcp
  "$BIN" doctor --profile "$PROFILE" --explain
}

mcp_alive() { curl -fsS "http://127.0.0.1:${MCP_PORT}/healthz" >/dev/null 2>&1; }

start_mcp() {
  "$ROOT/chord" start >/dev/null
  if ! mcp_alive; then
    mkdir -p "$ROOT/.run"
    setsid "$ROOT/node_modules/.bin/tsx" "$ROOT/src/mcp/server.ts" >>"$ROOT/.run/mcp.log" 2>&1 < /dev/null &
    echo $! > "$ROOT/.run/mcp.pid"
    for _ in $(seq 40); do mcp_alive && break; sleep 0.25; done
  fi
  mcp_alive || { echo "MCP サーバーが起動しない。ログ: $ROOT/.run/mcp.log"; exit 1; }
  echo "MCP サーバー: http://127.0.0.1:${MCP_PORT}/mcp"
}

cmd_run() {
  [ -f "$TUNNEL_CLIENT_PROFILE_DIR/$PROFILE.yaml" ] || cmd_setup
  load_env
  start_mcp
  echo "tunnel-client を起動する（ChatGPT から使うあいだは動かしておく。止めるのは Ctrl-C）"
  echo "状態: http://${HEALTH_ADDR}/readyz  管理画面: http://${HEALTH_ADDR}/ui"
  exec "$BIN" run --profile "$PROFILE"
}

case "${1:-}" in
  install) cmd_install ;;
  setup) cmd_setup ;;
  run) cmd_run ;;
  mcp) "$ROOT/chord" start >/dev/null; exec "$ROOT/node_modules/.bin/tsx" "$ROOT/src/mcp/server.ts" ;;
  *) sed -n '2,12p' "$0"; exit 1 ;;
esac
