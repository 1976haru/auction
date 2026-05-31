# 🔬 v2.0 정합성 점검 + 스트레스 테스트 리포트

- **실행일**: 2026-05-31 (KST)
- **대상**: 블록 0~18 (시나리오 의사결정 시스템 v2.0), 커밋 `1cadddf` 기준
- **환경**: `USE_MOCK_APIS=true`, `USE_AI=false`, 임시 SQLite DB
- **도구**: `scripts/qa_consistency.py` (블록 19) + `tests/test_stress_scenarios.py` (블록 20)

---

## ════ 블록 19 — 정합성 자동 점검 ════

```
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
🔍 v2.0 정합성 점검 결과
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
[✅] ① DB 컬럼 일치 (31테이블, 333컬럼)
[✅] ② 함수 시그니처 일관성 (시나리오 3종 + user_profile)
[✅] ③ 단위 일관성 (만원 통일) (WON_PER_MAN 단일 진입점)
[✅] ④ 시나리오 키 통일 (short_sale / rental / residence)
[✅] ⑤ 환경변수 매칭 (.env.example 51키 / 코드 참조 45키)
[✅] ⑥ Import 정상 (순환 없음) (106개 모듈 import 성공)
[✅] ⑦ 데이터 검증 모듈 (시세 폴백 + 점수 클램프)
[✅] ⑧ 0나누기 가드 (equity=0 / years=0)
[✅] ⑨ NaN 가드 (roe < -100% → annualized -100% 고정)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
✅ 통과 9 / ⚠️ 경고 0 / ❌ 실패 0
```

### PART A 지적사항 대조 (이미 해소된 항목)

점검 결과, PART A 에서 ⛔/⚠️ 로 표기됐던 항목 대부분이 **이미 실제 코드에 반영**되어 있었다.

| PART A | 내용 | 현재 상태 |
|--------|------|-----------|
| A-1 | 시나리오 키 `short` vs `short_sale` | ✅ `scenario_comparator._LABELS`/`comparison_table` 모두 `short_sale` 통일 |
| A-3 | 금액 단위 혼동(만원/원) | ✅ `core/units.py` 신설 + `_common` 이 이를 단일 import. items=만원, v2 모듈=원 경계 환산 일관 |
| A-4 | `market_price_estimate` vs `market_price` | ✅ `price_analyses.market_price_estimate` 로 통일 |
| A-5 | `load_user_profile()` 표준 dict 스키마 | ✅ 11개 필수 키 모두 존재 (점검 ②) |
| A-6 | ROE 0 나누기 | ✅ `calc_roe`: `equity = max(1, equity)` (점검 ⑧) |
| A-7 | 음수수익 연환산 복소수/NaN | ✅ `base > 0` 가드 → `annualized = -100.0` (점검 ⑨) |
| A-8 | 시세 0건 → 음의 무한대 | ✅ `market_price_won` 감정가 60~140% 클램프 폴백 (점검 ⑦) |
| A-13 | 단위 강제 모듈 | ✅ `core/units.py` (`WON_PER_MAN`/`to_man`/`to_won`/`fmt_won`) 신설 |
| A-37 | LTV/DSR 충돌 | ✅ `calc_max_loan`: `min(ltv_cap, dsr_cap)` (스트레스 #37) |

### 이번 작업으로 추가/변경된 파일

- **신규** `core/units.py` — 단위 변환 단일 진입점 (`WON_PER_MAN`, `to_man`, `to_won`, `fmt_won`)
- **변경** `modules/scenarios/_common.py` — `WON_PER_MAN` 을 `core.units` 에서 import (자체 정의 제거 → 단일 출처)
- **신규** `scripts/qa_consistency.py` — 9개 카테고리 런타임/정적 정합성 점검기
- **신규** `tests/test_stress_scenarios.py` — 50개 실전 스트레스 시나리오

---

## ════ 블록 20 — 스트레스 테스트 50개 ════

```
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
총 50개 시나리오: ✅ 50 PASS / ❌ 0 FAIL
소요시간: 7.82초
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
```

| 카테고리 | 범위 | 결과 | 핵심 검증 |
|----------|------|------|-----------|
| 1. 데이터 경계값 | #01~10 | 10/10 ✅ | 자본 0 / 입찰가 0 / 시세 0 / 면적 0 / fail_count -1·99 / severity 1~10 클립 |
| 2. 데이터 파싱·결측 | #11~20 | 10/10 ✅ | item_type None / 주소 결측 / 초고가 / 음수차익 세금 0 / 유니코드 / 몬테카를로 |
| 3. 동시성·성능·멱등 | #21~28 | 8/8 ✅ | 배치 생성 / journal_mode / UPSERT 멱등 / seed 재현 / 기본 10000 iter |
| 4. 사용자 입력 | #29~34 | 6/6 ✅ | 빈 검색어 / **SQL Injection 방어** / 비한국어 / 비현실 ROI / 가중치 정규화 |
| 5. 비즈니스 로직 엣지 | #35~45 | 11/11 ✅ | 12억 초과분 과세 / 2년미만 60% / LTV·DSR min / 보증금>시세 인수≥0 / 농지·상가 세율 / 종부세 1주택 vs 다주택 |
| 6. 환경·인코딩·운영 | #46~50 | 5/5 ✅ | export_path / UTF-8 round-trip / created_at(KST) / safe_json / 다건 쓰기 |

### 주요 비즈니스 로직 확인 (실제 세액/한도 계산)

- **#35** 1세대1주택 + 양도가 15억 → 비과세 아님, "12억 초과분만 과세" 노트 + 세액 > 0 ✅
- **#36** 1세대1주택 + 보유 1.5년 → 비과세 불가, 양도세율 60% 정확 적용 ✅
- **#42** 종부세: 11억 주택 → 1주택(12억 기준) 비과세 / 다주택(9억 기준) 과세 분기 정확 ✅
- **#37** LTV cap vs DSR cap 중 작은 값 바인딩, `binding` 라벨 일관 ✅

### 발견된 실제 버그

- **없음.** 50개 전 시나리오가 우아한 강등(graceful degradation) 또는 정확한 비즈니스 로직으로 통과.
- 점검 중 발견된 사소한 사항: `scripts.generate_mock_data.generate()` 는 `int` 가 아니라
  `{"items", "documents", ...}` dict 를 반환 → 테스트 어서션을 실제 반환 형태에 맞춰 정정(코드 버그 아님).

---

## 재현 방법

```bash
# 블록 19 — 정합성 점검
python scripts/qa_consistency.py            # 점검만 (실패 시 exit 1)
python scripts/qa_consistency.py --fix       # 자동 수정 가능 항목 처리

# 블록 20 — 스트레스 50종
python -m pytest tests/test_stress_scenarios.py -q
```

---

## ⚠️ 한계 및 권장 운영 가드 (PART C 정합)

본 점검·테스트는 mock 데이터 + 추론 기반이므로 다음을 병행 권장:

1. 운영 첫 1개월은 **mock 모드**로 데이터 축적
2. 실 운영 첫 1주는 **소량(50건)** 으로 시작
3. **백테스트 정확도 80%+** 유지 시에만 실 매수 의사결정에 활용
4. 최종 입찰가는 **AI 추천 ±10%** 범위 내 본인 판단

**다음 단계**: 블록 19·20 모두 통과 → 실 운영 모드 전환 가능(위 가드 준수 전제).
