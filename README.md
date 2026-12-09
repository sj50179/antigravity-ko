# antigravity-ko — Google Antigravity 2.0 한국어 언어 패치

**원본 `Antigravity.app`을 단 1바이트도 수정하지 않는** 무손상·업데이트 내성(Update-Resilient) 한국어 언어 패치입니다.  
(GitHub 저장소: `antigravity-ko` / 터미널 CLI 명령어: `agy-ko`)

> Zero-touch, update-resilient Korean localization pack for **Google Antigravity 2.0** (macOS / Windows / Linux).

---

## 주요 특징

- **추가 앱 생성 없음**: 별도의 복제 런처 앱(`Antigravity (한국어).app` 등)을 만들지 않습니다. 백그라운드 자동 감시 서비스가 평소처럼 실행하는 **원본 `Antigravity` 앱을 그대로 감지해** 자동으로 한국어 패치를 연결합니다.
- **자동 업데이트 후에도 유지**: `app.asar`나 앱 바이너리를 변조하지 않으므로 Antigravity가 새 버전으로 자동 업데이트되어도 한국어 패치가 사라지거나 깨지지 않습니다.
- **코드 서명 및 권한 보존**: Apple 공증/코드 서명과 macOS 접근성·마이크·키체인 권한(TCC)을 건드리지 않습니다.
- **외부 의존성 제로 (Zero Dependencies)**: 순수 Node.js 표준 모듈만 사용하며, Node.js가 설치되지 않은 환경에서도 Antigravity 자체 내장 Electron 런타임(`ELECTRON_RUN_AS_NODE=1`)으로 바로 실행됩니다.
- **React 안전한 실시간 번역**: DOM 노드를 삭제·래핑하지 않고 `Text.nodeValue` 및 UI 속성만 제자리에서 치환하므로 React 크래시가 발생하지 않습니다.
- **보호 영역 분리**: 사용자 프롬프트, AI 응답 본문, 코드 블록(`<pre>`/`<code>`), 터미널(`.xterm`), 파일 트리의 파일명 등은 번역하지 않고 원문 그대로 유지합니다.
- **실시간 한/영 전환**: 실행 중 언제든 단축키로 한국어 ↔ 영어를 즉시 전환할 수 있습니다.
- **사용자 정의 번역 지원**: `~/.agy-ko/custom.json`에 나만의 용어 번역을 추가하면 업데이트 후에도 유지됩니다.
- **하루 1회 사전 자동 동기화**: Antigravity 실행 시 하루 1회 GitHub에서 최신 사전(`locales/ko.json`, `locales/patterns.json`)만 스키마·보안 검증 후 안전하게 자동 갱신합니다(실행 코드는 자동 변경하지 않음, `AGY_KO_AUTO_SYNC=0`으로 비활성화 가능).
- **폭넓은 UI 번역 커버리지**: Antigravity v2.39.0 기준 **2,802개 UI 문구** 및 **107개 동적 패턴**(설정·권한·사용량 팝오버·모델 툴팁·작업 시간/푸터 등)을 지원합니다.

---

## 동작 원리

```text
사용자가 평소처럼 원본 Antigravity 앱 실행
  │
  ├─► 백그라운드 감시 서비스 (macOS LaunchAgent / Windows Startup / Linux systemd)
  │     └─► 새 Antigravity 실행 감지 시 --remote-debugging-port=0 으로 자동 연결
  │           (이미 실행 중이던 기존 대화 세션은 절대 강제 종료하지 않음)
  │
  └─► agy-ko CDP 브리지 (127.0.0.1 로컬 연결)
        └─► Hub UI(localhost/127.0.0.1)에만 React-safe 번역 엔진 주입
              ├─ 초기 로드·새로고침·업데이트 재실행 시 자동 적용
              └─ 외부 웹페이지(<webview>), 코드, 채팅 내용은 건드리지 않음
```

Antigravity가 업데이트되더라도 공식 `--remote-debugging-port` 및 Hub UI 구조가 유지되는 한 기존 번역은 자동으로 새 버전에 적용됩니다. 새 버전에 새 메뉴나 문구가 추가되면 [`agy-ko extract`](#새-버전-출시-후-번역-업데이트)로 미번역 문자열만 추출해 쉽게 보강할 수 있습니다.

---

## 빠른 설치

> **참고**: GitHub에 포크(Fork)하여 배포하는 경우, 환경 변수 `AGY_KO_REPO="내아이디/antigravity-ko"`를 지정해 설치할 수 있습니다.

### macOS / Linux (원라인 설치)

```bash
curl -fsSL https://raw.githubusercontent.com/sj50179/antigravity-ko/main/install.sh | bash
```

### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/sj50179/antigravity-ko/main/install.ps1 | iex
```

### Git 클론 후 로컬 설치 (개발자/기여자용)

```bash
git clone https://github.com/sj50179/antigravity-ko.git
cd antigravity-ko
./install.sh              # 자동 감시 서비스 포함 설치 (추천)
# 또는 ./install.sh --cli-only  # 백그라운드 서비스 없이 CLI(agy-ko)만 설치
# 또는 ./install.sh --link      # 저장소를 ~/.agy-ko에 심볼릭 링크 연결 (개발용)
```

---

## 사용 방법

### 1. 평소처럼 Antigravity 실행 (자동 감시 모드)

기본 설치를 완료하면 **추가 앱이나 별도 아이콘 없이** 기존과 똑같이 Dock / Spotlight / 시작 메뉴에서 **`Antigravity`**를 실행하면 자동으로 한국어 패치가 적용됩니다.

> 설치 시점에 이미 일반 모드로 실행 중이던 Antigravity 세션은 안전을 위해 건드리지 않습니다. 한 번 종료 후 다시 열거나 `agy-ko launch --restart`를 실행해 주세요.

### 2. CLI 명령어 (`agy-ko`)

```bash
agy-ko launch             # 한국어 패치 모드로 Antigravity 실행
agy-ko launch --restart   # 이미 실행 중이면 재시작 후 한국어 패치 적용
agy-ko service install    # 자동 감시 서비스 등록 및 시작
agy-ko service status     # 백그라운드 자동 감시 서비스 상태 확인
agy-ko service start|stop # 자동 감시 서비스 시작 / 중지
agy-ko service uninstall  # 자동 감시 서비스만 해제 (CLI는 유지)
agy-ko attach             # --remote-debugging-port 로 실행 중인 앱에 연결
agy-ko status                 # 설치된 앱 버전, 사전 크기, 브리지/서비스/동기화 상태 확인
agy-ko sync                   # GitHub에서 최신 한국어 사전 즉시 동기화
agy-ko stop                   # 실행 중인 한국어 브리지/워처 종료
agy-ko extract                # 새 Antigravity 버전에서 미번역 문자열 추출
agy-ko update                 # antigravity-ko 최신 버전으로 업데이트
```

> **업데이트 참고**: Git 기반 설치본은 `agy-ko update`로 코드와 사전이 함께 업데이트되며, Windows(`install.ps1`)나 비-Git 설치본에서도 `agy-ko sync` 또는 `agy-ko update`로 최신 사전을 즉시 내려받을 수 있습니다. 전체 CLI 스크립트까지 갱신할 때는 원라인 설치 명령을 다시 실행하면 되며 `custom.json`은 그대로 보존됩니다.

### 3. 실시간 한/영 전환 단축키

실행 중 언제든 아래 단축키를 누르면 한국어 패치를 켜거나 끄고(원본 English 복원) 우측 하단에 짧은 안내 배지가 표시됩니다.

- **macOS**: `Cmd + Option + Shift + K`
- **Windows / Linux**: `Ctrl + Alt + Shift + K`

---

## 사용자 지정 번역 (`custom.json`)

기본 사전을 덮어쓰거나 개인적으로 원하는 번역 문구를 추가하려면 `~/.agy-ko/custom.json` 파일을 생성하세요(Windows는 `%USERPROFILE%\.agy-ko\custom.json`).

```json
{
  "strings": {
    "New Conversation": "새 채팅 시작",
    "Ask anything": "무엇이든 질문하세요"
  }
}
```

이 파일은 `agy-ko`가 실행 중일 때 저장 즉시 실시간으로 반영(Hot-reload)되며, `agy-ko update`나 재설치 시에도 삭제되지 않습니다.

---

## 새 버전 출시 후 번역 업데이트

Antigravity가 업데이트되어 새로운 메뉴나 설정 항목이 추가된 경우, 설치된 바이너리에서 새 UI 문자열을 자동으로 추출할 수 있습니다.

```bash
agy-ko extract
# 결과: locales/missing.json 에 번역되지 않은 신규 문구만 정리됨
```

실행 중인 UI에서 동적으로 나타나는 문구까지 수집하고 싶다면 아래 옵션을 사용하세요:

```bash
agy-ko launch --restart --collect-missing
```

브라우저 DevTools 콘솔에서 `window.__agyKo.dumpMissing()`을 실행하면 화면에 노출된 미번역 UI 문자열 목록을 확인할 수 있습니다.

---

## 알려진 제한 사항

- **macOS 상단 시스템 메뉴바 (`File`, `Edit`, `View`, `Window`, `Help`)**:
  원본 `Antigravity.app`의 Apple 코드 서명·공증 및 자동 업데이트 무결성을 보존하기 위해 앱 번들 내부(`dist/menu.js` 등)는 수정하지 않습니다. 따라서 macOS 상단 네이티브 메뉴바는 영문으로 유지되며, 앱 내부의 모든 UI(사이드바, 채팅, 설정, 권한, 플러그인, 자동화, 서브에이전트, 터미널 헤더 등)가 한국어로 번역됩니다.
- **이미 일반 모드로 실행 중인 경우**:
  Antigravity가 `--remote-debugging-port` 없이 이미 실행 중일 때는 재시작(`agy-ko launch --restart`)이 필요합니다.

---

## 제거 방법

원본 Antigravity 앱은 전혀 건드리지 않으며, 패치 파일과 자동 감시 서비스만 깔끔하게 삭제합니다.

- **macOS / Linux**:
  ```bash
  bash ~/.agy-ko/uninstall.sh
  ```
- **Windows (PowerShell)**:
  ```powershell
  & "$env:USERPROFILE\.agy-ko\uninstall.ps1"
  ```

---

## FAQ

**Q. Antigravity가 업데이트되면 패치를 다시 설치해야 하나요?**

A. 아니요. 자동 감시 서비스(또는 `agy-ko launch`)를 사용하면 새 버전의 Antigravity에서도 기존 번역이 즉시 그대로 적용됩니다. GitHub에 새 번역이 추가되면 하루 1회 자동으로 최신 사전을 받아오며, 즉시 받으려면 `agy-ko sync`(또는 `agy-ko update`)를 실행하면 됩니다.

**Q. Node.js를 꼭 따로 설치해야 하나요?**

A. 아니요. Node.js가 설치되어 있지 않아도 Antigravity 내부의 Electron 런타임(`ELECTRON_RUN_AS_NODE=1`)을 이용해 자동으로 동작합니다.

**Q. AI가 작성해 주는 코드나 채팅 답변까지 강제로 바뀌지 않나요?**

A. 네. `<pre>`, `<code>`, 에디터, 터미널, 사용자/에이전트 메시지 본문 영역은 보호 구역으로 지정되어 번역 대상에서 완전히 제외됩니다.

---

## English Summary

`antigravity-ko` (CLI: `agy-ko`) is a zero-dependency, non-invasive Korean localization pack for Google Antigravity 2.0. Instead of patching signed `app.asar` or native binaries—which breaks Apple notarization, TCC permissions, and auto-updates—it launches Antigravity with `--remote-debugging-port=0` and attaches a React-safe DOM translation engine over loopback CDP (`127.0.0.1`). Existing translations survive Antigravity updates automatically, and new strings can be extracted from the installed binary at any time via `npm run extract`.

## 고지 및 보안 안내 (Disclaimer & Security)

- **비공식 프로젝트 및 상표권**: 이 프로젝트는 Google과 제휴·후원 관계가 없는 비공식 커뮤니티 프로젝트이며, `Google` 및 `Antigravity` 명칭과 상표권은 Google LLC에 귀속됩니다. 원본 앱 바이너리를 수정·재배포하지 않으며 MIT 라이선스(AS-IS) 조건하에 사용자 본인 책임으로 사용합니다.
- **보안 참고 (`--remote-debugging-port`)**: CDP 디버깅 포트는 외부 네트워크가 아닌 로컬 루프백(`127.0.0.1`)에만 바인딩되지만, 같은 OS 계정으로 실행 중인 다른 로컬 프로세스가 접근할 수 있습니다. 보안 정책이 엄격한 기업·공용 환경에서는 사용 전 보안 규정을 확인해 주세요.

## License

[MIT](LICENSE)
