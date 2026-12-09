#!/usr/bin/env bash
set -euo pipefail

AGY_KO_REPO="${AGY_KO_REPO:-sj50179/antigravity-ko}"
AGY_KO_BRANCH="${AGY_KO_BRANCH:-main}"
AGY_KO_HOME="${AGY_KO_HOME:-$HOME/.agy-ko}"
BIN_DIR="${AGY_KO_BIN_DIR:-$HOME/.local/bin}"

LINK_MODE=false
CLI_ONLY=false
for arg in "$@"; do
  case "$arg" in
    --link) LINK_MODE=true ;;
    --cli-only) CLI_ONLY=true ;;
    --help|-h)
      cat <<'USAGE'
antigravity-ko (CLI: agy-ko) 설치 스크립트 (macOS / Linux)

사용법:
  ./install.sh              ~/.agy-ko 설치 + 백그라운드 자동 감시 서비스 등록
                            (추가 앱 없이 기존 Antigravity 앱 그대로 실행 시 자동 한글화)
  ./install.sh --cli-only   백그라운드 서비스 없이 CLI(agy-ko)만 설치
  ./install.sh --link       현재 저장소를 ~/.agy-ko 로 심볼릭 링크 연결 (개발용)

환경 변수:
  AGY_KO_REPO               원격 설치 시 GitHub 저장소 (기본값: sj50179/antigravity-ko)
  AGY_KO_BRANCH             원격 설치 시 브랜치 (기본값: main)
  AGY_KO_HOME               설치 디렉터리 (기본값: ~/.agy-ko)
USAGE
      exit 0
      ;;
  esac
done

SCRIPT_DIR=""
if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi

echo "=== antigravity-ko (CLI: agy-ko) 설치 시작 ==="

if [[ -n "$SCRIPT_DIR" && -f "$SCRIPT_DIR/package.json" && -f "$SCRIPT_DIR/bin/agy-ko.mjs" ]]; then
  SOURCE_DIR="$SCRIPT_DIR"
  if [[ "$LINK_MODE" == "true" ]]; then
    if [[ -e "$AGY_KO_HOME" && ! -L "$AGY_KO_HOME" ]]; then
      BACKUP_CUSTOM=""
      if [[ -f "$AGY_KO_HOME/custom.json" ]]; then
        BACKUP_CUSTOM="$(mktemp)"
        cp "$AGY_KO_HOME/custom.json" "$BACKUP_CUSTOM"
      fi
      rm -rf "$AGY_KO_HOME"
      ln -s "$SOURCE_DIR" "$AGY_KO_HOME"
      if [[ -n "$BACKUP_CUSTOM" ]]; then
        mv "$BACKUP_CUSTOM" "$AGY_KO_HOME/custom.json"
      fi
    elif [[ -L "$AGY_KO_HOME" ]]; then
      ln -sfn "$SOURCE_DIR" "$AGY_KO_HOME"
    else
      ln -s "$SOURCE_DIR" "$AGY_KO_HOME"
    fi
    echo "[agy-ko] 심볼릭 링크 연결 완료: $AGY_KO_HOME -> $SOURCE_DIR"
  else
    mkdir -p "$AGY_KO_HOME"
    for dir in bin src locales scripts; do
      rm -rf "$AGY_KO_HOME/$dir"
      cp -R "$SOURCE_DIR/$dir" "$AGY_KO_HOME/$dir"
    done
    for file in package.json README.md LICENSE uninstall.sh; do
      if [[ -f "$SOURCE_DIR/$file" ]]; then
        cp "$SOURCE_DIR/$file" "$AGY_KO_HOME/$file"
      fi
    done
    echo "[agy-ko] 파일 복사 완료: $AGY_KO_HOME"
  fi
else
  if command -v git >/dev/null 2>&1; then
    if [[ -d "$AGY_KO_HOME/.git" ]]; then
      echo "[agy-ko] 기존 설치본 업데이트 중..."
      git -C "$AGY_KO_HOME" pull --ff-only
    else
      TMP_CUSTOM=""
      if [[ -f "$AGY_KO_HOME/custom.json" ]]; then
        TMP_CUSTOM="$(mktemp)"
        cp "$AGY_KO_HOME/custom.json" "$TMP_CUSTOM"
      fi
      rm -rf "$AGY_KO_HOME"
      git clone --depth 1 --branch "$AGY_KO_BRANCH" "https://github.com/${AGY_KO_REPO}.git" "$AGY_KO_HOME"
      if [[ -n "$TMP_CUSTOM" ]]; then
        mv "$TMP_CUSTOM" "$AGY_KO_HOME/custom.json"
      fi
    fi
  else
    TMP_TAR="$(mktemp -d)"
    TAR_URL="https://github.com/${AGY_KO_REPO}/archive/refs/heads/${AGY_KO_BRANCH}.tar.gz"
    echo "[agy-ko] 다운로드 중: $TAR_URL"
    curl -fsSL "$TAR_URL" | tar -xz -C "$TMP_TAR" --strip-components=1
    mkdir -p "$AGY_KO_HOME"
    for dir in bin src locales scripts; do
      rm -rf "$AGY_KO_HOME/$dir"
      cp -R "$TMP_TAR/$dir" "$AGY_KO_HOME/$dir"
    done
    for file in package.json README.md LICENSE uninstall.sh; do
      if [[ -f "$TMP_TAR/$file" ]]; then
        cp "$TMP_TAR/$file" "$AGY_KO_HOME/$file"
      fi
    done
    rm -rf "$TMP_TAR"
  fi
fi

chmod +x "$AGY_KO_HOME/bin/agy-ko.mjs" "$AGY_KO_HOME/src/bridge.mjs" "$AGY_KO_HOME/src/watcher.mjs" "$AGY_KO_HOME/scripts/extract-strings.mjs"
if [[ -f "$AGY_KO_HOME/uninstall.sh" ]]; then chmod +x "$AGY_KO_HOME/uninstall.sh"; fi

mkdir -p "$BIN_DIR"
cat > "$BIN_DIR/agy-ko" <<WRAPPER
#!/usr/bin/env bash
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:\$PATH"
AGY_KO_HOME="\${AGY_KO_HOME:-$AGY_KO_HOME}"
ENTRY="\$AGY_KO_HOME/bin/agy-ko.mjs"

if command -v node >/dev/null 2>&1; then
  exec node "\$ENTRY" "\$@"
fi

for candidate in /opt/homebrew/bin/node /usr/local/bin/node; do
  if [[ -x "\$candidate" ]]; then
    exec "\$candidate" "\$ENTRY" "\$@"
  fi
done

for agy_bin in \
  "/Applications/Antigravity.app/Contents/MacOS/Antigravity" \
  "\$HOME/Applications/Antigravity.app/Contents/MacOS/Antigravity" \
  "/opt/Antigravity/antigravity" \
  "/usr/share/antigravity/antigravity"; do
  if [[ -x "\$agy_bin" ]]; then
    export ELECTRON_RUN_AS_NODE=1
    exec "\$agy_bin" "\$ENTRY" "\$@"
  fi
done

echo "Error: Node.js 또는 Antigravity 실행 파일을 찾을 수 없습니다." >&2
exit 1
WRAPPER
chmod +x "$BIN_DIR/agy-ko"

# Clean up any legacy extra launcher apps from older versions
for legacy_app in "/Applications/Antigravity (한국어).app" "$HOME/Applications/Antigravity (한국어).app" "$HOME/.local/share/applications/antigravity-ko.desktop"; do
  if [[ -e "$legacy_app" ]]; then
    rm -rf "$legacy_app"
  fi
done

if [[ "$CLI_ONLY" == "false" ]]; then
  "$BIN_DIR/agy-ko" service install
fi

echo ""
echo "=== 설치 완료 ==="
if [[ "$CLI_ONLY" == "false" ]]; then
  echo "  - 별도 앱 추가 없이 기존 Antigravity 앱을 실행하면 자동으로 한국어가 적용됩니다."
  echo "  - 지금 이미 Antigravity가 실행 중이라면 한 번 종료 후 다시 열거나 'agy-ko launch --restart' 를 실행하세요."
else
  echo "  - CLI 전용 모드로 설치되었습니다. 'agy-ko launch --restart' 로 한국어 모드를 실행하세요."
fi
if [[ "$(uname -s)" == "Darwin" ]]; then
  echo "  - 실행 중 한/영 전환 단축키: Cmd + Option + Shift + K"
else
  echo "  - 실행 중 한/영 전환 단축키: Ctrl + Alt + Shift + K"
fi
if [[ ":$PATH:" != *":$BIN_DIR:"* ]]; then
  echo ""
  echo "  [참고] PATH에 $BIN_DIR 이 없으면 셸 설정(~/.zshrc 등)에 아래 줄을 추가하세요:"
  echo "    export PATH=\"$BIN_DIR:\$PATH\""
fi
