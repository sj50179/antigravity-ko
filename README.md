# antigravity-ko — Google Antigravity 2.0 한국어 언어 패치

원본 Antigravity 앱을 단 1바이트도 수정하지 않는 무손상·업데이트 내성 한국어 언어 패치입니다.  
(저장소: `antigravity-ko` · CLI: `agy-ko` · 지원 OS: **macOS / Windows / Linux**)

> Zero-touch, update-resilient Korean localization pack for **Google Antigravity 2.0** (macOS / Windows / Linux).

---

## 주요 특징

- **무손상 · 업데이트 내성**: `app.asar`나 앱 바이너리를 변조하지 않아 OS 코드 서명·권한과 자동 업데이트가 그대로 유지됩니다.
- **추가 런처 앱 없음**: 별도의 복제 앱이나 바로가기를 만들지 않습니다. 백그라운드 감시 서비스가 평소처럼 실행하는 원본 `Antigravity`를 자동 감지해 연결합니다.
- **안전한 실시간 번역**: React DOM 구조를 깨뜨리지 않고 UI 텍스트만 제자리 치환하며, 프롬프트·AI 응답 본문·코드 블록·터미널·파일명은 번역하지 않습니다.
- **하루 1회 사전 자동 동기화**: 하루 1회 GitHub에서 `ko.json`·`patterns.json`만 스키마·보안 검증 후 자동 갱신합니다(실행 코드 자동 변경 없음, `AGY_KO_AUTO_SYNC=0`으로 비활성화 가능).
- **외부 의존성 제로**: Node.js가 없어도 Antigravity 내장 런타임으로 동작하며, Antigravity v2.39.0 기준 **2,802개 UI 문구 + 107개 동적 패턴**을 지원합니다.

---

## 빠른 설치

### macOS / Linux

```bash
curl -fsSL https://raw.githubusercontent.com/sj50179/antigravity-ko/main/install.sh | bash
```

### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/sj50179/antigravity-ko/main/install.ps1 | iex
```

> **참고**: 백그라운드 서비스 없이 CLI만 설치하려면 로컬 클론 후 `./install.sh --cli-only` (macOS/Linux) 또는 `.\install.ps1 -CliOnly` (Windows)를 실행하세요.

---

## 사용 방법

기본 설치 후 평소처럼 **원본 `Antigravity` 앱**을 실행하면 자동으로 한국어가 적용됩니다.  
*(설치 시점에 이미 실행 중이던 세션은 강제 종료하지 않습니다. 한 번 재시작하거나 `agy-ko launch --restart`를 실행하세요.)*

### 플랫폼별 요약

| 항목 | macOS | Windows | Linux |
| :--- | :--- | :--- | :--- |
| **자동 감시 서비스** | LaunchAgent | 시작프로그램 (`Startup`) | `systemd --user` |
| **실시간 한/영 전환** | `Cmd + Option + Shift + K` | `Ctrl + Alt + Shift + K` | `Ctrl + Alt + Shift + K` |
| **사용자 사전 경로** | `~/.agy-ko/custom.json` | `%USERPROFILE%\.agy-ko\custom.json` | `~/.agy-ko/custom.json` |
| **제거 명령** | `bash ~/.agy-ko/uninstall.sh` | `& "$env:USERPROFILE\.agy-ko\uninstall.ps1"` | `bash ~/.agy-ko/uninstall.sh` |

### 주요 CLI 명령어 (`agy-ko`)

```bash
agy-ko launch --restart              # 한국어 패치 모드로 Antigravity 실행/재시작
agy-ko status                        # 앱 버전, 사전 수, 브리지·서비스·동기화 상태 확인
agy-ko sync                          # GitHub에서 최신 한국어 사전 즉시 동기화
agy-ko update                        # 최신 버전으로 업데이트 (비-Git/Windows는 사전 즉시 갱신)
agy-ko stop                          # 실행 중인 브리지·워처 중지
agy-ko service status|start|stop     # 백그라운드 자동 감시 서비스 제어 (install|uninstall 지원)
```

---

## 사용자 지정 번역 (`custom.json`)

위 플랫폼별 경로에 `custom.json`을 만들면 기본 사전보다 최우선으로 적용되며, 저장 즉시 실시간 반영되고 업데이트 후에도 유지됩니다.

```json
{
  "strings": {
    "New Conversation": "새 채팅 시작",
    "Ask anything": "무엇이든 질문하세요"
  }
}
```

---

## 알려진 제한 사항

- **OS 네이티브 상단 메뉴바 (`File`, `Edit`, `View`, `Window`, `Help`)**: 앱 바이너리 무결성을 유지하기 위해 네이티브 메뉴바는 영문으로 남고, 앱 내부 UI 전체가 한국어로 번역됩니다.
- **이미 일반 모드로 실행 중인 세션**: `--remote-debugging-port` 없이 실행 중인 기존 창은 `agy-ko launch --restart`로 재시작해야 적용됩니다.

---

## 기여 및 번역 보강

새 Antigravity 버전의 미번역 문자열 추출(`agy-ko extract`) 및 번역 기여 방법은 [CONTRIBUTING.md](CONTRIBUTING.md)를 참고해 주세요.

---

## 고지 및 보안 안내

- **비공식 프로젝트 및 상표권**: Google과 제휴·후원 관계가 없는 비공식 커뮤니티 프로젝트이며, `Google` 및 `Antigravity` 상표권은 Google LLC에 귀속됩니다. 원본 앱 바이너리를 수정·재배포하지 않으며 MIT 라이선스(AS-IS)로 제공됩니다.
- **로컬 CDP 보안 참고**: `--remote-debugging-port=0`은 로컬 루프백(`127.0.0.1`)에만 바인딩되지만 동일 OS 계정의 다른 로컬 프로세스가 접근할 수 있습니다. 보안 정책이 엄격한 기업·공용 환경에서는 사용 전 사내 규정을 확인해 주세요.

## License

[MIT](LICENSE)
