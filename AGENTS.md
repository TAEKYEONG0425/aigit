# AGENTS.md — 에이지트 AIGIT

이 저장소에서 코드를 고치거나 PR을 만들기 전에 읽는 코딩 에이전트 지침입니다.
**Karpathy Skills 4원칙**과 **Ponytail 사다리 규칙**을 이 저장소에 맞게 짧게 옮겼습니다.

## 1. 코딩 원칙 (Karpathy Skills 4원칙)

1. **Think Before Coding — 코딩 전 가정 명시**
   - 불확실한 조건·임의 값은 추측해서 채우지 않는다.
   - 가정과 선택지가 갈리면 먼저 밝히고 확인한다. 조용히 하나를 고르지 않는다.
2. **Simplicity First — 단순함 우선**
   - 요청된 범위 밖의 기능·추상화·옵션을 미리 만들지 않는다.
   - 한 번만 쓰는 코드에 구조를 얹지 않는다. 더 짧게 쓸 수 있으면 짧게 쓴다.
3. **Surgical Changes — 수술적 변경**
   - 요청에 직접 닿는 줄만 수정한다.
   - 기존에 잘 동작하던 코드·UI·이름·설정을 건드리거나 리팩터링하지 않는다.
4. **Goal-Driven Execution — 검증 기반 완료**
   - 성공 기준을 먼저 잡고, 관련 테스트/실행 검증 결과를 PR에 남긴다.

## 2. Ponytail 사다리 규칙 — 새 코드를 쓰기 전에 위에서부터 확인

1. 이 코드가 정말 필요한가?
2. 저장소에 이미 비슷한 함수/헬퍼가 있는가?
3. 언어 표준 라이브러리·플랫폼 기본 기능으로 되는가?
4. 이미 설치된 의존성으로 해결되는가?
5. 한 줄~최소 코드로 되는가?

> 입력 검증·예외 처리·보안·접근성은 절대 깎지 않는다.

## 3. PR 리뷰 체크리스트

- [ ] 요청 범위 밖 변경 없음
- [ ] 기존 기능/데이터 무회귀 확인
- [ ] 비밀값·토큰 하드코딩 없음
- [ ] 위험 로직·버그 수정에는 테스트 동반
- [ ] PR 설명에 **변경한 것 / 건드리지 않은 것 / 확인 방법**을 짧게 기록

## 4. 이 저장소에서 확인하기

- Node.js 22.18 이상, 외부 패키지 없음.
- `npm test` (`node --test test/*.test.mjs`)

## 출처

- Karpathy Skills — [multica-ai/andrej-karpathy-skills](https://github.com/multica-ai/andrej-karpathy-skills) (README에 MIT 표기, LICENSE 파일 없음)
- Ponytail — [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail) (MIT)
