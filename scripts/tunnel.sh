#!/usr/bin/env bash
# Play from ChatGPT over MCP: start the MCP server and OpenAI's official tunnel-client.
#
#   scripts/tunnel.sh install   install tunnel-client from the official GitHub release into .run/bin (SHA256 checked)
#   scripts/tunnel.sh setup     create the profile and check it with doctor
#   scripts/tunnel.sh run       start the web app and MCP server in the background, run tunnel-client in the foreground (Ctrl-C stops)
#   scripts/tunnel.sh mcp       run only the MCP server in the foreground (for local testing)
#
# Keep secrets out of the repository. Put them in ~/.config/claude-chord/tunnel.env (chmod 600):
#   CONTROL_PLANE_TUNNEL_ID=tunnel_...
#   CONTROL_PLANE_API_KEY=sk-...     # Runtime API key (Tunnels Read + Use). Never an Admin key
#
# Currently unused (ChatGPT Work uses `./chord remote start` instead). Bash only: written and tested on Linux
# (install fetches the Linux build; setsid and stat -c are GNU). macOS needs tweaks; no Windows support.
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
      echo "Warning: $ENV_FILE has mode $(stat -c %a "$ENV_FILE"). Run chmod 600 on it" >&2
    fi
    set -a
    # shellcheck disable=SC1090
    . "$ENV_FILE"
    set +a
  fi
  : "${CONTROL_PLANE_TUNNEL_ID:?CONTROL_PLANE_TUNNEL_ID is not set (put it in $ENV_FILE)}"
  : "${CONTROL_PLANE_API_KEY:?CONTROL_PLANE_API_KEY is not set (put it in $ENV_FILE)}"
}

cmd_install() {
  local os=linux arch
  case "$(uname -m)" in x86_64) arch=amd64 ;; aarch64 | arm64) arch=arm64 ;; *) echo "Unsupported CPU: $(uname -m)"; exit 1 ;; esac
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
  # The profile only holds the tunnel ID and a reference saying "read the key from the environment". The key itself is never written.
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
  mcp_alive || { echo "The MCP server did not start. Log: $ROOT/.run/mcp.log"; exit 1; }
  echo "MCP server: http://127.0.0.1:${MCP_PORT}/mcp"
}

cmd_run() {
  [ -f "$TUNNEL_CLIENT_PROFILE_DIR/$PROFILE.yaml" ] || cmd_setup
  load_env
  start_mcp
  echo "Starting tunnel-client (keep it running while you use ChatGPT; Ctrl-C stops it)"
  echo "Status: http://${HEALTH_ADDR}/readyz  Admin UI: http://${HEALTH_ADDR}/ui"
  exec "$BIN" run --profile "$PROFILE"
}

case "${1:-}" in
  install) cmd_install ;;
  setup) cmd_setup ;;
  run) cmd_run ;;
  mcp) "$ROOT/chord" start >/dev/null; exec "$ROOT/node_modules/.bin/tsx" "$ROOT/src/mcp/server.ts" ;;
  *) sed -n '2,14p' "$0"; exit 1 ;;
esac
