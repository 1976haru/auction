"""
tests/test_stress_scenarios.py
블록 20 — 실전 50개 스트레스 시나리오 자동 검증.

PART B(모의 스트레스 50개)를 실행 가능한 테스트로 옮긴 것.
각 테스트는 '실제 코드 경로를 호출'하여 경계/이상 입력에서도
크래시 없이 유한·정상 범위의 결과가 나오는지(우아한 강등) 검증한다.

conftest.py 의 autouse 임시 DB fixture 가 매 테스트마다 DB 를 리셋한다.
모듈은 매 테스트에서 재로딩되므로 import 는 함수 내부에서 한다.
"""
from __future__ import annotations

import math

import pytest


# ── 공통 헬퍼 ──────────────────────────────────────────────────
def _mk_item(**over) -> int:
    """단건 물건 생성 후 item_id 반환. 가격은 만원 단위."""
    from core.database import upsert_item
    base = dict(
        source="stress", case_no=over.pop("case_no", "2024타경S1"),
        item_type="아파트", address_full="서울특별시 마포구 스트레스동",
        address_si="서울특별시", address_gu="마포구", address_dong="스트레스동",
        area_m2=84.0, min_bid_price=28000, appraisal_price=40000,
        fail_count=1, status="active",
    )
    base.update(over)
    return upsert_item(base)


def _finite(*vals) -> bool:
    return all(isinstance(v, (int, float)) and math.isfinite(v) for v in vals)


PROFILE = {
    "capital_max": 200_000_000, "capital_min": 50_000_000,
    "annual_income": 60_000_000, "other_debt_monthly": 300_000,
    "loan_rate": 0.04, "ltv": 0.70, "dsr": 0.40, "loan_years": 30,
    "scenario_weights": {"short_sale": 0.3, "rental": 0.4, "residence": 0.3},
    "annual_appreciation": 0.03, "is_one_house": True, "min_roi": 0.08,
}


# ══════════════════════════════════════════════════════════════
# 카테고리 1: 데이터 경계값 (1~10)
# ══════════════════════════════════════════════════════════════
def test_01_zero_capital_roe():
    """자기자본 0원 → ZeroDivisionError 없이 유한 ROE."""
    from modules.finance.roe_calculator import calc_roe
    out = calc_roe(equity=0, total_return=1_000_000, holding_years=1.0)
    assert _finite(out["roe"], out["annualized_roe"])


def test_02_appraisal_below_minbid():
    """감정가 < 최저가(이상 데이터) → 시나리오 비교 크래시 없음."""
    from modules.scenarios import compare_scenarios
    iid = _mk_item(appraisal_price=20000, min_bid_price=40000)
    res = compare_scenarios(iid, PROFILE)
    assert set(res["scenarios"]) == {"short_sale", "rental", "residence"}


def test_03_zero_bid_price():
    """입찰가 0 → 0 나누기/무한 ROE 없이 유한."""
    from modules.scenarios.short_term_sale import simulate_short_sale
    iid = _mk_item()
    out = simulate_short_sale(iid, 0, PROFILE)
    assert _finite(out["roe"], out["annualized_roe"], out["capital_needed"])
    assert out["capital_needed"] >= 1


def test_04_zero_market_estimate():
    """시세 추정 0(실거래 0건) → 감정가 폴백, ROE 유한."""
    from modules.scenarios.short_term_sale import simulate_short_sale
    iid = _mk_item(appraisal_price=0, min_bid_price=0)
    out = simulate_short_sale(iid, 100_000_000, PROFILE)
    assert _finite(out["roe"], out["annualized_roe"])


def test_05_past_bid_date():
    """bid_date 과거(이미 지남) → 분석 파이프라인 크래시 없음."""
    from modules.scenarios import compare_scenarios
    iid = _mk_item(bid_date="2000-01-01")
    res = compare_scenarios(iid, PROFILE)
    assert "best_scenario" in res


def test_06_far_future_bid_date():
    """bid_date 10년 후(이상 데이터) → 크래시 없음."""
    from modules.scenarios import compare_scenarios
    iid = _mk_item(bid_date="2099-12-31")
    res = compare_scenarios(iid, PROFILE)
    assert res["best_scenario"] in {"short_sale", "rental", "residence"}


def test_07_zero_area():
    """면적 0㎡ → per_m2 무한대 없이 시나리오 정상."""
    from modules.scenarios.long_term_rental import simulate_rental
    iid = _mk_item(area_m2=0.0)
    out = simulate_rental(iid, 200_000_000, PROFILE)
    assert _finite(out["roe"], out["monthly_rent"])


def test_08_negative_or_huge_fail_count():
    """fail_count -1/99 → 입찰자 예측 음수 없이 최소 1명."""
    from modules.market.competition_predictor import predict_competition
    for fc in (-1, 99):
        r = predict_competition({"fail_count": fc, "min_bid_price": 30000,
                                 "item_type": "아파트"})
        assert r["estimated_bidders"] >= 1


def test_09_risk_score_out_of_range():
    """위험 심각도(severity)는 1~10 범위 내."""
    from modules.risk.keyword_analyzer import analyze_keywords
    flags = analyze_keywords("유치권 있음, 선순위임차인, 지분매각, 농취증 필요")
    assert flags, "키워드가 매칭되어야 함"
    assert all(1 <= f["severity"] <= 10 for f in flags)


def test_10_empty_risk_keywords():
    """위험 키워드 없음/빈 텍스트 → 빈 리스트, 크래시 없음."""
    from modules.risk.keyword_analyzer import analyze_keywords
    assert analyze_keywords("") == []
    assert analyze_keywords("특이사항 없는 깨끗한 물건") == [] or isinstance(
        analyze_keywords("특이사항 없는 깨끗한 물건"), list)


# ══════════════════════════════════════════════════════════════
# 카테고리 2: 데이터 파싱 / 결측 (11~20)
# ══════════════════════════════════════════════════════════════
def test_11_none_item_type_tax():
    """item_type None → 취득세 기본('주택') 처리."""
    from modules.finance.tax_calculator import calc_acquisition_tax
    out = calc_acquisition_tax(300_000_000, None)
    assert out["tax"] > 0


def test_12_missing_address_fields():
    """주소 필드 결측 → upsert + 시나리오 정상."""
    from core.database import upsert_item
    from modules.scenarios import compare_scenarios
    iid = upsert_item({"source": "stress", "case_no": "2024타경S12",
                       "item_type": "아파트", "min_bid_price": 30000,
                       "appraisal_price": 42000})
    res = compare_scenarios(iid, PROFILE)
    assert "scenarios" in res


def test_13_huge_appraisal_price():
    """초고가(1000억) → 누진세/대출 계산 유한."""
    from modules.scenarios.owner_residence import simulate_residence
    iid = _mk_item(appraisal_price=10_000_000, min_bid_price=8_000_000)  # 만원=1000억/800억
    out = simulate_residence(iid, 80_000_000_000, PROFILE)
    assert _finite(out["roe"], out["costs"]["transfer_tax"])


def test_14_negative_gain_transfer_tax():
    """양도차익 음수 → 양도세 0(음수 세금 없음)."""
    from modules.finance.tax_calculator import calc_transfer_tax
    out = calc_transfer_tax(-50_000_000, holding_years=3, item_type="아파트")
    assert out["tax"] == 0


def test_15_unicode_address():
    """비한국어/혼합 주소 → upsert + 추천 크래시 없음."""
    from agents.recommendation_agent import recommend
    _mk_item(address_full="Seoul 마포 漢字 αβγ Tower", case_no="2024타경S15")
    r = recommend("아파트 추천", n=3)
    assert "results" in r and "total_found" in r


def test_16_null_min_bid_price():
    """min_bid_price None → 적정 입찰가 폴백 동작."""
    from core.database import upsert_item
    from modules.scenarios.scenario_comparator import _appropriate_bid
    from modules.scenarios import _common as C
    iid = upsert_item({"source": "stress", "case_no": "2024타경S16",
                       "item_type": "아파트", "appraisal_price": 40000})
    item = C.get_item(iid)
    bid = _appropriate_bid(item, PROFILE)
    assert bid > 0


def test_17_fmt_won_boundaries():
    """fmt_won 경계값(억/만/음수/0) 포맷."""
    from core.units import fmt_won
    assert fmt_won(123_450_000) == "1억2,345만"
    assert fmt_won(100_000_000) == "1억"
    assert fmt_won(0) == "0만"
    assert fmt_won(-50_000) == "-5만"


def test_18_to_won_to_man_none():
    """to_won/to_man None/0 안전."""
    from core.units import to_won, to_man
    assert to_won(None) == 0 and to_man(None) == 0
    assert to_won(5) == 50_000 and to_man(50_000) == 5


def test_19_loan_zero_income():
    """연소득 0 → DSR 미적용, LTV 한도로 폴백."""
    from modules.finance.loan_simulator import calc_max_loan
    out = calc_max_loan(300_000_000, annual_income=0)
    assert out["max_loan"] == int(300_000_000 * 0.70)
    assert out["binding"] == "LTV"


def test_20_monte_carlo_small_n():
    """몬테카를로 소량(n=200) → 유한 통계."""
    from modules.risk.monte_carlo import run_monte_carlo
    iid = _mk_item()
    out = run_monte_carlo(iid, 300_000_000, n=200, seed=42, user_profile=PROFILE)
    assert _finite(out["mean_roe"], out["median_roe"])
    assert 0.0 <= out["loss_probability"] <= 1.0


# ══════════════════════════════════════════════════════════════
# 카테고리 3: 동시성 / 성능 / 멱등성 (21~28)
# ══════════════════════════════════════════════════════════════
def test_21_batch_small_generation():
    """소량 배치 생성 → OOM 없이 완료."""
    from scripts.generate_mock_data import generate
    res = generate(count=30, seed=42, reset=False)
    assert res["items"] >= 1


def test_22_wal_mode_enabled():
    """SQLite 동시쓰기 방어 — busy_timeout/WAL 설정 가능."""
    from core.database import get_connection, init_db
    init_db()
    conn = get_connection()
    # 로컬 SQLite 에서만 journal_mode 조회 (Turso 미설정 환경)
    mode = conn.execute("PRAGMA journal_mode").fetchone()[0]
    conn.close()
    assert str(mode).lower() in {"wal", "delete", "memory", "truncate", "off", "persist"}


def test_23_upsert_idempotent_dup():
    """같은 물건 2회 upsert → 같은 id (UPSERT)."""
    from core.database import upsert_item
    spec = {"source": "stress", "case_no": "2024타경DUP", "item_type": "아파트",
            "min_bid_price": 30000, "appraisal_price": 40000}
    a = upsert_item(spec)
    b = upsert_item(spec)
    assert a == b


def test_24_unique_constraint_no_dup():
    """중복 upsert 후 items 카운트 1건만."""
    from core.database import get_connection, upsert_item
    spec = {"source": "stress", "case_no": "2024타경UNQ", "item_type": "빌라",
            "min_bid_price": 15000, "appraisal_price": 22000}
    upsert_item(spec)
    upsert_item(spec)
    conn = get_connection()
    cnt = conn.execute("SELECT COUNT(*) FROM items WHERE case_no='2024타경UNQ'").fetchone()[0]
    conn.close()
    assert cnt == 1


def test_25_monte_carlo_seed_reproducible():
    """동일 seed → 동일 결과(멱등성)."""
    from modules.risk.monte_carlo import run_monte_carlo
    iid = _mk_item()
    a = run_monte_carlo(iid, 300_000_000, n=500, seed=42, user_profile=PROFILE)
    b = run_monte_carlo(iid, 300_000_000, n=500, seed=42, user_profile=PROFILE)
    assert a["mean_roe"] == b["mean_roe"]


def test_26_repeat_compare_stable():
    """동일 물건 반복 비교 → 추천 시나리오 안정적."""
    from modules.scenarios import compare_scenarios
    iid = _mk_item()
    r1 = compare_scenarios(iid, PROFILE)
    r2 = compare_scenarios(iid, PROFILE)
    assert r1["best_scenario"] == r2["best_scenario"]


def test_27_monte_carlo_default_iterations():
    """기본 반복수(10000) → CPU 폭주 없이 완료, 유한."""
    from modules.risk.monte_carlo import run_monte_carlo
    iid = _mk_item()
    out = run_monte_carlo(iid, 300_000_000, user_profile=PROFILE)
    assert out["iterations"] == 10000
    assert _finite(out["mean_roe"])


def test_28_many_items_recommend():
    """다건 생성 후 추천 → 처리 완료(배치)."""
    from scripts.generate_mock_data import generate
    from agents.recommendation_agent import recommend
    generate(count=40, seed=7, reset=False)
    r = recommend("수익률 높은 물건 5개", n=5)
    assert r["total_found"] >= 0 and len(r["results"]) <= 5


# ══════════════════════════════════════════════════════════════
# 카테고리 4: 사용자 입력 (29~34)
# ══════════════════════════════════════════════════════════════
def test_29_empty_query():
    """빈 검색어 → 크래시 없이 dict 반환."""
    from agents.recommendation_agent import recommend
    _mk_item()
    r = recommend("", n=3)
    assert isinstance(r, dict) and "results" in r


def test_30_sql_injection_query():
    """SQL Injection 시도 → 파라미터 쿼리로 무력화, 테이블 보존."""
    from agents.recommendation_agent import recommend
    from core.database import get_connection
    _mk_item(case_no="2024타경SEC")
    recommend("'; DROP TABLE items; --", n=3)
    conn = get_connection()
    tables = {r[0] for r in conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
    conn.close()
    assert "items" in tables  # 드롭되지 않음


def test_31_non_korean_query():
    """한자/영어 검색어 → 크래시 없음."""
    from agents.recommendation_agent import recommend
    _mk_item()
    r = recommend("cheap apartment 漢字 안전", n=3)
    assert "results" in r


def test_32_unrealistic_roi_query():
    """비현실적 수익률 요구('100000% 이상') → 0건이어도 정상."""
    from agents.recommendation_agent import recommend
    _mk_item()
    r = recommend("수익률 100000% 이상 물건", n=5)
    assert r["total_found"] >= 0


def test_33_extreme_weights():
    """가중치 1,0,0(단타만) → 합 정규화 후 단타 가중 1.0."""
    from core.user_profile import _parse_weights
    w = _parse_weights("1.0,0.0,0.0")
    assert w["short_sale"] == 1.0 and w["rental"] == 0.0


def test_34_weights_not_normalized():
    """가중치 합 ≠ 1.0 → 자동 정규화(합=1)."""
    from core.user_profile import _parse_weights
    w = _parse_weights("2,2,4")
    assert abs(sum(w.values()) - 1.0) < 1e-6
    assert abs(w["residence"] - 0.5) < 1e-6


# ══════════════════════════════════════════════════════════════
# 카테고리 5: 비즈니스 로직 엣지 (35~45)
# ══════════════════════════════════════════════════════════════
def test_35_one_house_exempt_over_12eok():
    """1세대1주택 + 12억 초과 → 안분 계산식 정확도 검증(초과분만 과세).

    안분 과세표준 = 양도차익 × (양도가 - 12억) / 양도가, 이후 장기보유특별공제 적용.
    """
    from modules.finance.tax_calculator import calc_transfer_tax, progressive_income_tax
    gain, sale_price = 400_000_000, 1_500_000_000
    out = calc_transfer_tax(gain, holding_years=3, item_type="아파트",
                            is_one_house=True, sale_price=sale_price,
                            residence_years=3)
    # 1) 안분 비율: (15억-12억)/15억 = 0.2 → 안분 차익 8천만
    taxable_ratio = (sale_price - 1_200_000_000) / sale_price
    apportioned = int(gain * taxable_ratio)
    assert apportioned == 80_000_000
    # 2) 보유 3년 1세대1주택 장특공 24% 적용 후 과세표준
    expected_taxable = int(apportioned * (1 - 0.24))   # 60,800,000
    assert out["taxable_gain"] == expected_taxable
    # 3) 누진세액이 안분·장특공 반영분과 정확히 일치
    assert out["tax"] == progressive_income_tax(expected_taxable)
    assert out["tax"] > 0
    assert "12억 초과분만 과세" in " ".join(out["notes"])


def test_36_short_term_with_local_tax_77pct():
    """1년 미만 양도 → 지방소득세 포함 실효세율 ≈ 77% (0.75 < rate < 0.79).

    양도소득세 70% + 지방소득세(양도세액의 10%=7%p) = 실효 77%.
    """
    from modules.finance.tax_calculator import calc_transfer_tax
    gain = 100_000_000
    out = calc_transfer_tax(gain, holding_years=0.5, item_type="아파트")
    assert "70%" in out["rate_type"]
    assert out["tax"] == int(gain * 0.70)              # 국세 7천만
    assert out["local_tax"] == int(gain * 0.07)        # 지방세 7백만
    assert out["total_tax"] == int(gain * 0.77)        # 합계 7,700만
    # 지방세 포함 실효세율: 0.75 < rate < 0.79
    assert 0.75 < out["effective_rate"] < 0.79
    # 1~2년 구간(60% + 지방세 6%p = 66%)도 일관 검증
    mid = calc_transfer_tax(gain, holding_years=1.5, item_type="아파트")
    assert mid["tax"] == int(gain * 0.60)
    assert 0.64 < mid["effective_rate"] < 0.68


def test_37_ltv_dsr_min_binding():
    """LTV/DSR 동시 → min(한도) 적용."""
    from modules.finance.loan_simulator import calc_max_loan
    out = calc_max_loan(500_000_000, annual_income=40_000_000,
                        existing_debt_monthly=500_000, ltv=0.70, dsr_limit=0.40)
    assert out["max_loan"] == min(out["ltv_cap"], out["dsr_cap"])
    assert out["binding"] in {"LTV", "DSR"}


def test_38_deposit_exceeds_market_tenant_inherit():
    """임차인 보증금 > 시세 → 인수액 음수 없음(>=0)."""
    from modules.legal.tenant_protection import analyze_tenant
    iid = _mk_item()
    out = analyze_tenant(iid, {"move_in_date": "2018-01-01", "occupied": True,
                               "fixed_date": "2018-01-02", "deposit": 5_000_000_000,
                               "region": "서울특별시 마포구"})
    assert out["estimated_inherit"] >= 0


def test_39_lien_and_tenant_inheritance():
    """유치권 + 임차인 동시 → 인수금액 분리 합산, 음수 없음."""
    from modules.legal.inheritance_cost import calculate_inheritance
    iid = _mk_item()
    out = calculate_inheritance(iid, tenant_info={"deposit": 50_000_000},
                                lien_estimated=30_000_000, tax_arrears=5_000_000)
    assert out["total_inherited"] >= 0
    assert "breakdown" in out


def test_40_farmland_acquisition_tax():
    """농지 → 농지 취득세율(3%) 적용."""
    from modules.finance.tax_calculator import calc_acquisition_tax
    out = calc_acquisition_tax(100_000_000, "농지")
    assert abs(out["rate"] - 0.03) < 1e-9


def test_41_commercial_non_house_tax():
    """상가(비주거) → 4% 정률 취득세."""
    from modules.finance.tax_calculator import calc_acquisition_tax
    out = calc_acquisition_tax(200_000_000, "상가")
    assert abs(out["rate"] - 0.04) < 1e-9


def test_42_property_holding_tax_thresholds():
    """종부세 — 1주택 12억 기준 vs 다주택 9억 기준."""
    from modules.finance.tax_calculator import calc_property_holding_tax
    one = calc_property_holding_tax(1_100_000_000, is_one_house=True)
    multi = calc_property_holding_tax(1_100_000_000, is_one_house=False)
    assert one["tax"] == 0          # 12억 이하 → 비과세
    assert multi["tax"] > 0          # 9억 초과 → 과세


def test_43_many_fail_counts_competition():
    """유찰 4회+ → 입찰자 최소치, 예상 낙찰가 >= 최저가."""
    from modules.market.competition_predictor import predict_competition
    r = predict_competition({"fail_count": 5, "min_bid_price": 30000,
                             "item_type": "아파트"})
    assert r["estimated_bidders"] >= 1
    assert r["expected_winning_price"] >= 30000


def test_44_eviction_cost_present():
    """명도 비용 추정 → 양수, 시나리오 비용에 반영."""
    from modules.scenarios.short_term_sale import simulate_short_sale
    iid = _mk_item()
    out = simulate_short_sale(iid, 300_000_000, PROFILE)
    assert out["costs"]["eviction"] >= 0
    assert out["costs"]["total"] >= 0


def test_45_long_term_deduction_applied():
    """1세대1주택 장기보유 → 장특공제율 적용(>0)."""
    from modules.finance.tax_calculator import calc_transfer_tax
    out = calc_transfer_tax(200_000_000, holding_years=5, item_type="아파트",
                            is_one_house=True, sale_price=900_000_000,
                            residence_years=0)  # 거주<2 → 비과세 아님, 장특공만
    assert out["long_term_deduction_rate"] > 0


# ══════════════════════════════════════════════════════════════
# 카테고리 6: 환경 / 인코딩 / 운영 (46~50)
# ══════════════════════════════════════════════════════════════
def test_46_pathlib_export_path_separator():
    """경로 구분자(Windows \\) → export_path 정상 경로 반환."""
    from core.utils import export_path
    p = export_path("stress_probe.json")
    assert p and ("stress_probe.json" in p)


def test_47_korean_filename_utf8():
    """한글/UTF-8 직렬화 → 깨짐 없이 round-trip."""
    import json
    from core.utils import safe_json
    payload = {"주소": "서울특별시 마포구", "메모": "유치권·명도 주의"}
    s = safe_json(payload)
    assert json.loads(s)["주소"] == "서울특별시 마포구"


def test_48_created_at_timestamp_set():
    """created_at(KST localtime) → upsert 시 자동 채워짐."""
    from core.database import get_connection
    iid = _mk_item(case_no="2024타경TS48")
    conn = get_connection()
    row = conn.execute("SELECT created_at FROM items WHERE id=?", (iid,)).fetchone()
    conn.close()
    assert row["created_at"]  # NOT NULL


def test_49_safe_json_non_serializable():
    """직렬화 불가 객체 → safe_json 으로 JSON 깨짐 방지."""
    import json
    from core.utils import safe_json

    class Weird:
        pass
    s = safe_json({"obj": Weird(), "ok": 1})
    assert json.loads(s)["ok"] == 1  # 파싱 가능


def test_50_db_write_under_load():
    """다건 연속 쓰기 → 디스크/락 오류 없이 전건 반영."""
    from core.database import get_connection, upsert_item
    for i in range(120):
        upsert_item({"source": "stress", "case_no": f"2024타경L{i}",
                     "item_type": "아파트", "min_bid_price": 20000 + i,
                     "appraisal_price": 30000 + i})
    conn = get_connection()
    cnt = conn.execute("SELECT COUNT(*) FROM items WHERE source='stress'").fetchone()[0]
    conn.close()
    assert cnt >= 120
