# VC 출자 검토 Multi-Agent 시스템

LP(Limited Partner) 투자자 입장에서 VC에 출자 검토 시 활용하는 AI 보고서 생성 시스템입니다.
**14개 Claude Agent**가 4단계로 협업하여 전문 투자 보고서를 자동 생성합니다.

---

## 아키텍처

```
Phase 1 (병렬 6개)  →  Phase 2 (병렬 4개)  →  Phase 3 (검증 + Feedback Loop)  →  Phase 4 (최종 보고)
```

| Phase | Agent | 역할 |
|-------|-------|------|
| 1 | PMO Agent | LP 투자검토 총괄 기획 및 업무 분배 |
| 1 | 팀 검토 Agent | GP 핵심 인력 구성, 역량, 검증 |
| 1 | 투자전략 Agent | GP의 투자 대상, 조건, 전략 분석 |
| 1 | 포트폴리오 Agent | 포트폴리오 및 트랙레코드 분석 |
| 1 | 운영구조 Agent | 운영방식, 사후관리, 밸류업 역량 |
| 1 | 펀드구조 Agent | 펀드 법적 구조, LPA 조건 검토 |
| 2 | DD 종합 Agent | Phase 1 결과 종합, 핵심 출자 논리 구축 |
| 2 | 투자목적 정합성 Agent | LP 투자 목적 5개 영역 정합성 평가 |
| 2 | 리스크 평가 Agent | 5대 출자 리스크 및 완화장치 평가 |
| 2 | 전략인사이트 Agent | Go/No-Go 의견 및 전략적 제언 |
| 3 | 리뷰 Agent | Fact Check, 데이터 정확성 검증 |
| 3 | 비평 Agent | 5대 기준 정량 평가 (Feedback Loop 판단) |
| 3 | 질문생성 Agent | GP 대상 DD 질문서 생성 |
| 4 | 논리구조 Agent | 보고서 논리 구조화 및 스토리라인 |
| 4 | 최종보고 Agent | 투자위원회 보고용 최종 보고서 생성 |

**Feedback Loop**: Phase 3 비평 Agent 점수가 35/50점 미만이면 Phase 2를 재실행합니다 (최대 2회).

---

## 빠른 시작

### 1. 사전 요구사항
- Node.js 18+ ([nodejs.org](https://nodejs.org))
- Anthropic API Key ([console.anthropic.com](https://console.anthropic.com))

### 2. 설치

```bash
cd vc_dd_agent
npm install
```

### 3. 실행

```bash
npm start
```

브라우저에서 `http://localhost:3000` 접속

---

## 웹사이트 공유 방법

### 방법 A: ngrok (즉시 공유, 로컬 PC 실행 중 유지)

```bash
# ngrok 설치 (최초 1회)
# https://ngrok.com 에서 계정 생성 후 다운로드

# 터미널 1: 서버 실행
npm start

# 터미널 2: ngrok으로 외부 공개
ngrok http 3000
```

ngrok이 출력하는 `https://xxxx.ngrok.io` URL을 공유하면 됩니다.

---

### 방법 B: Railway (무료 클라우드 배포, 상시 접속 가능)

1. [railway.app](https://railway.app) 가입
2. GitHub에 이 프로젝트 Push
3. Railway에서 "Deploy from GitHub" 선택
4. 환경변수 불필요 (API Key는 사용자가 웹에서 직접 입력)
5. 배포 완료 시 `https://xxx.railway.app` URL 발급

---

### 방법 C: Render (무료 플랜, 슬립 있음)

1. [render.com](https://render.com) 가입
2. "New Web Service" → GitHub 연결
3. Build Command: `npm install`
4. Start Command: `npm start`
5. 배포 후 URL 공유

---

## 사용 방법

1. **API Key 입력**: Anthropic API Key 입력 (sk-ant-...)
2. **GP 정보 입력**: 분석 대상 GP명 및 설명
3. **LP 투자 목적 입력**: 투자목적 정합성 평가 기준
4. **참고자료 첨부**: GP 제공 IR 자료, PPM, 재무제표 등 (PDF/Excel/Word/이미지)
5. **지시사항 입력**: 특별 분석 요청사항
6. **분석 시작**: 14개 Agent가 실시간으로 협업하여 보고서 생성
7. **결과 확인**: 각 Agent 카드 클릭 → 상세 분석 내용 확인
8. **최종 보고서**: 투자위원회 보고용 보고서 인쇄/PDF 저장

---

## 지원 파일 형식

| 형식 | 확장자 | 처리 방식 |
|------|--------|-----------|
| PDF | .pdf | Claude API 직접 분석 |
| 엑셀 | .xlsx, .xls | 텍스트 변환 후 분석 |
| Word | .docx, .doc | 텍스트 추출 후 분석 |
| 이미지 | .jpg, .png | Claude Vision 분석 |
| 텍스트 | .txt | 직접 분석 |

---

## 기술 스택

- **Backend**: Node.js + Express
- **AI**: Anthropic Claude (claude-sonnet-4-6)
- **스트리밍**: Server-Sent Events (SSE)
- **파일 처리**: Multer + xlsx
- **Frontend**: Vanilla JS + Marked.js (Markdown 렌더링)

---

## 파일 구조

```
vc_dd_agent/
├── server.js        # Express 서버 + SSE + 오케스트레이터
├── agents.js        # 14개 Agent 정의 및 프롬프트
├── package.json
├── public/
│   ├── index.html   # 메인 UI
│   ├── styles.css   # 스타일
│   └── app.js       # 프론트엔드 로직
└── README.md
```

---

## 비용 참고

Claude claude-sonnet-4-6 기준, 분석 1회당 예상 비용:
- 첨부 자료 없음: ~$0.5-1.0
- PDF/자료 첨부 시: ~$1-3 (자료 분량에 따라 다름)
