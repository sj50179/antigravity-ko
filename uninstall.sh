#!/usr/bin/env bash
set -euo pipefail

AGY_KO_HOME="${AGY_KO_HOME:-$HOME/.agy-ko}"
BIN_DIR="${AGY_KO_BIN_DIR:-$HOME/.local/bin}"

echo "=== antigravity-ko (agy-ko) 제거 시작 ==="

if [[ -x "$BIN_DIR/agy-ko" ]]; then
  "$BIN_DIR/agy-ko" service uninstall >/dev/null 2>&1 || true
  "$BIN_DIR/agy-ko" stop >/dev/null 2>&1 || true
  rm -f "$BIN_DIR/agy-ko"
  echo "[agy-ko] CLI 제거됨: $BIN_DIR/agy-ko"
fi

# Ensure plist/systemd unit is cleaned even if CLI was already missing
PLIST_PATH="$HOME/Library/LaunchAgents/io.github.sj50179.antigravity-ko.plist"
if [[ -f "$PLIST_PATH" ]]; then
  launchctl unload -w "$PLIST_PATH" >/dev/null 2>&1 || true
  rm -f "$PLIST_PATH"
  echo "[agy-ko] LaunchAgent 제거됨: $PLIST_PATH"
fi

SYSTEMD_PATH="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/antigravity-ko.service"
if [[ -f "$SYSTEMD_PATH" ]]; then
  systemctl --user disable --now antigravity-ko.service >/dev/null 2>&1 || true
  rm -f "$SYSTEMD_PATH"
  echo "[agy-ko] systemd 서비스 제거됨: $SYSTEMD_PATH"
fi

if [[ -e "$AGY_KO_HOME" || -L "$AGY_KO_HOME" ]]; then
  rm -rf "$AGY_KO_HOME"
  echo "[agy-ko] 데이터 디렉터리 제거됨: $AGY_KO_HOME"
fi

for legacy_app in "/Applications/Antigravity (한국어).app" "$HOME/Applications/Antigravity (한국어).app" "$HOME/.local/share/applications/antigravity-ko.desktop"; do
  if [[ -e "$legacy_app" ]]; then
    rm -rf "$legacy_app"
  fi
done

echo "=== 제거 완료 (원본 Antigravity 앱은 건드리지 않았습니다) ==="
