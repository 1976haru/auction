# 🔎 실데이터 파이프라인 첫 실행 — mock 대비 필드 영향 리포트

- **실행일**: 2026-05-31 (KST)
- **명령**: `python scripts/run_daily_pipeline.py --real --count 50 --top 5`
- **환경**: `.env` 의 모든 외부 API 키 **미설정**(PUBLIC_DATA / ONBID / KAKAO / NAVER / ANTHROPIC = EMPTY), `USE_MOCK_APIS=true`

> 이번 작업으로 `run_daily_pipeline` 에 `--real` 플래그를 신설했다(기존엔 `use_mock` 인자가
> 선언만 되고 무시되어 항상 mock 생성). 이제 `--real` 은 `populate_real_data.populate()` 로 라우팅된다.

---

## 1. 실행 결과 (관측된 사실)

```
[real-populate] USE_MOCK_APIS=true 또는 PUBLIC_DATA_KEY 없음 - mock 데이터로 대체
=== 오늘의 파이프라인 요약 ===
전체 물건: 300건 (누적, 직전 실행 포함)
분석 완료: 시세 300건 / 위험 300건
오늘 액션: 626건 / 변경 감지 0건
브리핑: 실거래가 매칭 가능 282건 / 고위험 키워드 223건 / 후보 5 / 주의 5
소요 23.03초
```

**핵심 관측**: `--real` 로 호출했지만 키 부재로 `populate_real_data` 가 **mock 으로 전량 폴백**했다.
즉, 실제 온비드/법원 물건은 **0건** 수집됐고 화면상 결과는 100% 합성 데이터다.

---

## 2. ⚠️ 가장 중요한 발견 — "조용한 mock 폴백"

실데이터 모드에서 **하드 에러(크래시)가 나는 필드는 없다.** 대신 각 보강 단계가
소스 부재 시 **조용히 mock 으로 대체**되어, 결과가 "완전해 보이지만 전부 합성"인 위험이 있다.

| 보강 단계 | 실데이터 소스 | 키 없을 때 동작 | 위험 |
|-----------|---------------|-----------------|------|
| 실거래가 매칭 `price_matcher` | 국토부 molit | `_mock_fetch_trades` 합성 거래로 폴백 | 🔴 `market_price_estimate`/`confidence` 가 가짜인데 정상값처럼 보임 |
| 권리분석 `rights_timeline` | 등기부등본 텍스트 | orchestrator 가 `parse_rights("")` 호출 → `_generate_mock(item_id)` | 🔴 권리/말소기준/인수금액 전부 합성 |
| 문서/리스크 `risk_flags` | 매각물건명세서·현황조사서 | `populate_real_data` 가 `mock_documents` 로 채움(real 다운로드 미구현) | 🔴 유치권·임차인 등 키워드가 무작위 합성 |
| 입지 `location_scores` | 카카오 지오코딩/키워드 | 지오코딩 실패 → `_common.location_total` 예외 폴백 `50` | 🟠 모든 물건 입지 50점 균일화 |

→ **권고**: real 모드 진입 시 각 단계가 mock 으로 폴백하면 **명시적 WARN 메트릭**을 남기고,
대시보드/브리핑에 `data_source: synthetic` 배지를 노출해 합성 데이터 오인을 방지할 것.
(PART A A-9 의 "한도 모니터링 메트릭" 과 같은 맥락)

> ✅ **반영 완료 (2026-05-31)** — `core/provenance.py` 신설로 위 권고를 구현했다.
> - 물건 단위 `items.is_synthetic` + `items.data_source_map` 기록 (레이어별 real/synthetic)
> - 실데이터 모드에서 폴백 시 `metrics(name='mock_fallback', tags={layer,item_id})` 적재
>   → `python scripts/show_metrics.py` 가 "⚠️ 실데이터 모드인데 mock 폴백 발생: market_price N건 …" 경고
> - `run_daily_pipeline --real` 종료 시 출처 요약(완전 실데이터 / 부분 합성 / strict 추천가능) 출력
> - 대시보드(streamlit + 정적 docs)에 🧪 데모 데이터 배지 + 상세 출처 배너
> - `REAL_MODE_STRICT=true` 시 합성 물건을 추천에서 제외(`recommendation_agent`)
>
> **실측(키 미설정, USE_MOCK_APIS=false, 50건)**:
> ```
> ✅ 실데이터 50건 중:
>    - 완전 실데이터: 0건
>    - 부분 합성: 50건 (물건·문서·시세·입지 mock)
>    - 추천 가능(strict): 0건
> mock_fallback: market_price 50건, items 50건, documents 50건, location 50건
> ```
>
> ✅ **입지 계측 누락 해결 (2026-05-31)** — `run_full_analysis`(일별 파이프라인)에 입지
> 스코어링(`total_scorer.analyze_all`)을 시세 다음·시나리오 이전에 연결. 이제 일별 파이프라인에서도
> `location_scores` 적재 + provenance `location` 기록 + `mock_fallback`(location) 메트릭이 잡힌다.
> 중복 방지: `calculate_location_score(skip_if_fresh=True)` — 당일 계산 결과 있으면 재사용(일별 ↔ v2 `--analyze` 경로 dedup).
> 남은 한계: 실 문서/등기부 다운로드 미구현이라 `documents`/`rights` 는 키가 있어도 합성.

---

## 3. 물건 코어 필드 — 스키마/단위 정합성 (real 어댑터 vs mock)

`real_onbid_api.list_public_sale_items()` 와 `mock_onbid_api` 는 **동일한 18개 키**를 반환.
키가 실제로 채워졌을 때(키 보유 가정) 깨지는 필드는 다음과 같다.

| 필드 | mock | real(`real_onbid_api`) | 판정 |
|------|------|------------------------|------|
| `appraisal_price`/`min_bid_price` | 만원 정수 | `_parse_price` = `int(...)//10000` → **만원** | ✅ 단위 일치(원→만원 환산 정확) |
| `bid_date` | `"2026-06-04~2026-06-06"` (범위) | `bidBgnDt` 단일값(`YYYYMMDD`/`datetime`) | ✅ `parse_date` 가 4개 포맷+범위 모두 처리 |
| `case_no` | None(공매) | None | ✅ 일치(공매는 관리번호 사용) |
| `court_name` | None | None | ✅ 일치 |
| `mgmt_no` | `PS-YYYY-NNNNN` | `pblsaleNo`/`mgtNo` | ⚠️ 포맷 상이(조인/표시엔 무영향) |
| `area_m2` | 합성 실수 | `airSpc` → float, 결측 시 `0.0` | 🟠 결측 시 0 → 단가계산 폴백(스트레스 #07 가드 존재) |
| `raw_json` | 미설정 | 미설정(키 없음) | ⚠️ 원본 추적 정보 없음(양쪽 동일) |
| `fail_count`/`floor`/`total_floor` | 합성 | `bidFailNt`/`flrNo`/`totFlrNo`, 결측 시 0/"" | 🟠 결측 가능, 가드 존재 |

**결론**: 물건 코어 스키마는 real↔mock **정합**. 단위(만원) 환산도 경계에서 정확.
실데이터로 바꿔도 코어 필드는 깨지지 않는다. 깨지는 것은 **외부 API 키가 필요한 보강 레이어**다.

---

## 4. 실데이터 검증을 위한 다음 단계

1. **키 발급/설정**: `.env` 에 `PUBLIC_DATA_SERVICE_KEY`, `KAKAO_REST_API_KEY` 입력 + `USE_MOCK_APIS=false`
2. **폴백 가시화**: 각 보강 단계의 mock 폴백 시 `metrics(name='mock_fallback', tags=...)` 적재 → `show_metrics` 노출
3. **실 문서 파이프라인**: 온비드/법원 공고문 다운로드 → `documents.extracted_text` 실데이터화 → 권리/리스크를 합성에서 분리
4. **소량 검증**: 키 설정 후 `--real --count 50` 재실행하여 `source='public_sale'` 실물건의 결측률(area/bid_date/price) 측정
5. **유닛 가드 회귀**: `scripts/qa_consistency.py` ③(단위) + 스트레스 #07/#16(결측 가드) 으로 실데이터 결측 내성 재확인

---

## 부록 — 변경된 코드

- `scripts/run_daily_pipeline.py`: `--real` 플래그 추가, `use_mock=False` 시 `populate_real_data.populate()` 라우팅(기존 무시되던 `use_mock` 인자 실연결)
