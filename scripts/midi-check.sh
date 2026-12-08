#!/usr/bin/env bash
# Check that a MIDI keyboard is visible to Linux (USB, driver, ALSA ports, permissions).
# Linux only (ALSA). On macOS / Windows, open the web UI and check with `./chord status`
# (the "MIDI inputs" line shows the devices the browser sees, and the event count grows as you play).
# Usage:
#   scripts/midi-check.sh              # check detection only
#   scripts/midi-check.sh --listen 10  # also listen for 10 seconds and print events (play keys and pedal meanwhile)
# Output is English; set CLAUDE_CHORD_LANG=ja (or "lang": "ja" in ~/.config/claude-chord/settings.json) for Japanese.
set -u

listen_sec=0
if [ "${1:-}" = "--listen" ]; then
  listen_sec="${2:-10}"
fi

lang="${CLAUDE_CHORD_LANG:-}"
if [ -z "$lang" ]; then
  settings="${CLAUDE_CHORD_SETTINGS:-$HOME/.config/claude-chord/settings.json}"
  if grep -q '"lang"[[:space:]]*:[[:space:]]*"ja"' "$settings" 2>/dev/null; then lang=ja; else lang=en; fi
fi
# t "English" "日本語": pick the message for the current language
t() { if [ "$lang" = "ja" ]; then printf '%s' "$2"; else printf '%s' "$1"; fi; }

ok() { echo "[OK]   $*"; }
ng() { echo "[NG]   $*"; }
info() { echo "[INFO] $*"; }

if [ "$(uname -s)" != "Linux" ]; then
  ng "$(t "This script is Linux-only (ALSA). On macOS / Windows, open the web UI and check with ./chord status" \
          "このスクリプトは Linux（ALSA）専用。macOS / Windows ではWebUIを開いて ./chord status で確認する")"
  exit 1
fi

# 1. Is a USB MIDI interface (class 01 / subclass 03) connected?
midi_usb=""
for intf in /sys/bus/usb/devices/*:*; do
  [ -r "$intf/bInterfaceClass" ] || continue
  if [ "$(cat "$intf/bInterfaceClass")" = "01" ] && [ "$(cat "$intf/bInterfaceSubClass")" = "03" ]; then
    dev="${intf%:*}"
    name="$(cat "$dev/manufacturer" 2>/dev/null) $(cat "$dev/product" 2>/dev/null)"
    midi_usb="$midi_usb\n  $(basename "$dev"): $name"
  fi
done
if [ -n "$midi_usb" ]; then
  ok "$(t "USB MIDI device found:" "USB MIDIデバイスあり:")$(echo -e "$midi_usb")"
else
  ng "$(t "No USB MIDI device found (not connected, a charge-only cable, or not class compliant)" \
          "USB MIDIデバイスが見つからない（未接続、ケーブルが充電専用、またはクラスコンプライアントでない機種）")"
fi

# 2. Driver
if lsmod | grep -q '^snd_usb_audio'; then
  ok "$(t "snd_usb_audio is loaded" "snd_usb_audio ロード済み")"
else
  ng "$(t "snd_usb_audio is not loaded (it normally loads when the device is plugged in; manually: sudo modprobe snd-usb-audio)" \
          "snd_usb_audio 未ロード（デバイスを挿すと通常は自動でロードされる。手動なら: sudo modprobe snd-usb-audio）")"
fi

# 3. ALSA rawmidi ports
ports="$(amidi -l 2>/dev/null | tail -n +2)"
if [ -n "$ports" ]; then
  ok "$(t "rawmidi ports:" "rawmidiポート:")"; echo "$ports" | sed 's/^/  /'
else
  ng "$(t "amidi -l shows no ports" "amidi -l にポートが出ない")"
fi

# 4. ALSA sequencer clients (what the browser's Web MIDI sees)
seq_clients="$(aconnect -i 2>/dev/null | grep '^client' | grep -v -E "'System'|'Midi Through'")"
if [ -n "$seq_clients" ]; then
  ok "$(t "sequencer input clients:" "sequencer入力クライアント:")"; echo "$seq_clients" | sed 's/^/  /'
else
  ng "$(t "No sequencer input clients" "sequencerに入力クライアントがない")"
fi

# 5. Permissions
if [ -r /dev/snd/seq ] && [ -w /dev/snd/seq ]; then
  ok "$(t "/dev/snd/seq is readable and writable" "/dev/snd/seq を読み書きできる")"
else
  ng "$(t "No permission on /dev/snd/seq (sudo usermod -aG audio \$USER, then log in again)" \
          "/dev/snd/seq に権限がない（sudo usermod -aG audio \$USER のあと再ログイン）")"
fi

# 6. Do events actually arrive?
if [ "$listen_sec" -gt 0 ]; then
  port="$(echo "$seq_clients" | head -1 | sed -E 's/^client ([0-9]+):.*/\1:0/')"
  if [ -z "$port" ]; then
    ng "$(t "No port to listen on; skipping listen" "受信するポートがないので listen をスキップ")"
    exit 1
  fi
  info "$(t "Listening on $port for ${listen_sec} seconds. Play some keys and the pedal" \
            "${listen_sec}秒間 $port を受信する。鍵盤とペダルを触ってもらう")"
  out="$(timeout "$listen_sec" aseqdump -p "$port" 2>&1)"
  echo "$out" | sed 's/^/  /' | head -40
  if echo "$out" | grep -q 'Note on'; then
    ok "$(t "Received Note on" "Note on を受信できた")"
  else
    ng "$(t "No Note on arrived" "Note on が来なかった")"
  fi
  if echo "$out" | grep -q 'controller 64'; then
    ok "$(t "Received the sustain pedal (CC64)" "サステインペダル(CC64)を受信できた")"
  else
    info "$(t "No CC64 (pedal not pressed, or not connected)" "CC64は来なかった（ペダルを踏んでいないか、未接続）")"
  fi
fi
