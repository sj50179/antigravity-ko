# 기여 가이드 (Contributing to antigravity-ko)

Antigravity 한국어 언어 패치에 기여해 주셔서 감사합니다!

## 새 Antigravity 버전 문자열 추출 및 번역 방법

1. 저장소를 포크(Fork)하고 로컬에 클론합니다.
   ```bash
   git clone https://github.com/sj50179/antigravity-ko.git
   cd antigravity-ko
   ```

2. 설치된 Antigravity에서 미번역 UI 문자열을 추출합니다.
   ```bash
   npm run extract
   ```
   완료되면 `locales/missing.json` 파일에 아직 번역되지 않은 UI 문자열이 저장됩니다.

3. `locales/missing.json`에서 실제 사용자에게 보이는 UI 문구를 선별해 `locales/ko.json`의 `"strings"` 객체에 알파벳 순으로 추가합니다.
   - 내부 디버그 문자열이나 코드/정규식 토큰은 추가하지 않습니다.
   - 숫자가 동적으로 바뀌는 문구는 `locales/patterns.json`에 정규식 패턴으로 추가합니다.

4. 번역 용어 기준을 맞춰 주세요:
   - `Workspace` → `워크스페이스`
   - `Conversation` → `대화`
   - `Subagent` → `서브에이전트`
   - `Artifact` → `아티팩트`
   - `Plugin` → `플러그인`
   - `Skill` → `스킬`
   - `Rule` → `규칙`
   - `Sandbox` → `샌드박스`
   - `Automation` → `자동화`
   - `Terminal` → `터미널`
   - 레이블/메뉴는 간결한 명사형(`"새 대화"`, `"설정"`), 설명/확인 창은 자연스러운 경어체(`"이 대화를 삭제하시겠습니까?"`)를 사용합니다.

5. 로컬에서 바로 테스트하려면 개발용 링크 모드로 설치해 실행해 보세요.
   ```bash
   ./install.sh --link
   agy-ko launch --restart
   ```

6. PR을 올리기 전에 반드시 검증 스크립트와 테스트를 모두 통과해야 합니다.
   ```bash
   npm run validate
   npm test
   ```
