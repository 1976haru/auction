"""
tests/test_provenance.py
데이터 출처(real/synthetic) 추적 + strict 모드 + mock_fallback 메트릭 검증.

conftest 의 autouse 임시 DB fixture 는 USE_MOCK_APIS=true 로 설정한다.
(= 순수 mock/데모 모드 → 합성이지만 폴백 경보는 울리지 않음)
"""
from __future__ import annotations

import json


def _mk_item(case_no: str, **over) -> int:
    from core.database import upsert_item
    base = dict(source="prov", case_no=case_no, item_type="아파트",
                address_full="서울특별시 마포구 출처동", address_si="서울특별시",
                address_gu="마포구", area_m2=84.0, min_bid_price=28000,
                appraisal_price=40000, fail_count=1, status="active")
    base.update(over)
    return upsert_item(base)


# ── 출처 기록 ──────────────────────────────────────────────────
def test_mock_generate_marks_synthetic():
    """mock 생성 물건은 is_synthetic=1, items/documents 레이어 synthetic."""
    from scripts.generate_mock_data import generate
    from core import provenance
    from core.database import get_connection
    generate(count=6, seed=42, reset=False)
    conn = get_connection()
    rows = conn.execute("SELECT id, is_synthetic, data_source_map FROM items").fetchall()
    conn.close()
    assert rows
    for r in rows:
        assert r["is_synthetic"] == 1
        m = json.loads(r["data_source_map"])
        assert m.get("items") == provenance.SYNTHETIC
        assert m.get("documents") == provenance.SYNTHETIC


def test_price_fallback_marks_synthetic():
    """mock 모드 시세분석 → price 레이어 synthetic 기록."""
    from agents.price_analysis_agent import analyze_item_price
    from core import provenance
    iid = _mk_item("PROV-PRICE")
    res = analyze_item_price(iid)
    assert res["source"] == provenance.SYNTHETIC
    assert provenance.get(iid)["map"]["price"] == provenance.SYNTHETIC
    assert provenance.get(iid)["is_synthetic"] is True


def test_location_fallback_marks_synthetic():
    """mock 모드 입지분석 → location 레이어 synthetic 기록."""
    from modules.location.total_scorer import calculate_location_score
    from core import provenance
    iid = _mk_item("PROV-LOC")
    res = calculate_location_score(iid)
    assert res["source"] == provenance.SYNTHETIC
    assert provenance.get(iid)["map"]["location"] == provenance.SYNTHETIC


def test_data_source_map_json_valid():
    """data_source_map 은 유효한 JSON dict."""
    from core import provenance
    from core.database import get_connection
    iid = _mk_item("PROV-JSON")
    provenance.mark(iid, "price", provenance.SYNTHETIC)
    provenance.mark(iid, "items", provenance.REAL)
    conn = get_connection()
    raw = conn.execute("SELECT data_source_map FROM items WHERE id=?", (iid,)).fetchone()[0]
    conn.close()
    parsed = json.loads(raw)
    assert parsed["price"] == "synthetic" and parsed["items"] == "real"


def test_real_mark_keeps_non_synthetic():
    """모든 레이어 real 이면 is_synthetic=0 유지."""
    from core import provenance
    iid = _mk_item("PROV-REAL")
    provenance.mark(iid, "items", provenance.REAL)
    provenance.mark(iid, "price", provenance.REAL)
    assert provenance.get(iid)["is_synthetic"] is False


# ── mock_fallback 메트릭 (실데이터 모드에서만) ──────────────────
def test_no_fallback_metric_in_mock_mode():
    """순수 mock 모드(USE_MOCK_APIS=true)에서는 mock_fallback 메트릭 미적재."""
    from core import provenance
    from core.observability import get_metrics
    iid = _mk_item("PROV-NOMETRIC")
    provenance.mark(iid, "price", provenance.SYNTHETIC)
    assert get_metrics("mock_fallback", hours=24) == []


def test_fallback_metric_in_real_mode(monkeypatch):
    """실데이터 모드(USE_MOCK_APIS=false)에서 synthetic 폴백 → mock_fallback 적재."""
    import core.config as config
    from core import provenance
    from core.observability import get_metrics
    monkeypatch.setattr(config, "USE_MOCK_APIS", False)
    iid = _mk_item("PROV-METRIC")
    provenance.mark(iid, "price", provenance.SYNTHETIC)
    rows = get_metrics("mock_fallback", hours=24)
    assert rows, "실데이터 모드에서 mock_fallback 메트릭이 적재되어야 함"
    layers = [(r.get("tags") or {}).get("layer") for r in rows]
    assert "price" in layers


# ── strict 모드 추천 제외 ──────────────────────────────────────
def test_strict_mode_excludes_synthetic(monkeypatch):
    """REAL_MODE_STRICT=true → 합성 물건은 추천에서 제외."""
    monkeypatch.setenv("REAL_MODE_STRICT", "true")
    from core import provenance
    from agents.recommendation_agent import recommend

    syn = _mk_item("PROV-SYN")
    real = _mk_item("PROV-REC-REAL")
    provenance.mark(syn, "price", provenance.SYNTHETIC)      # 합성
    provenance.mark(real, "items", provenance.REAL)          # 실데이터
    provenance.mark(real, "price", provenance.REAL)

    res = recommend("아파트 추천 10개", n=10)
    ids = [r["item"]["id"] for r in res["results"]]
    assert syn not in ids
    assert res["excluded_synthetic"] >= 1
    assert res["strict_mode"] is True


def test_non_strict_keeps_synthetic_with_warning():
    """기본(strict=false)에서는 합성 물건도 추천하되 경고 노출."""
    from core import provenance
    from agents.recommendation_agent import recommend
    iid = _mk_item("PROV-WARN")
    provenance.mark(iid, "price", provenance.SYNTHETIC)
    res = recommend("아파트 추천 10개", n=10)
    assert res["strict_mode"] is False
    if res["synthetic_count"]:
        assert "합성 데이터" in res["synthetic_warning"]


# ── 집계 ───────────────────────────────────────────────────────
def test_summarize_counts():
    """summarize: 완전 실데이터 / 부분 합성 / strict 추천가능 집계."""
    from core import provenance
    a = _mk_item("PROV-SUM-A")
    b = _mk_item("PROV-SUM-B")
    provenance.mark(a, "items", provenance.REAL)
    provenance.mark(a, "price", provenance.REAL)
    provenance.mark(a, "location", provenance.REAL)
    provenance.mark(b, "items", provenance.REAL)
    provenance.mark(b, "price", provenance.SYNTHETIC)   # 부분 합성
    s = provenance.summarize([a, b])
    assert s["total"] == 2
    assert s["fully_real"] == 1
    assert s["partial_synthetic"] == 1
    assert s["recommendable_strict"] == 1
    assert s["by_layer"].get("price") == 1


# ── 입지 계측 일관성 (일별 파이프라인) ──────────────────────────
def test_location_in_daily_pipeline():
    """run_full_analysis 실행 후 location_scores 레코드 + provenance 기록."""
    from scripts.generate_mock_data import generate
    from agents.agent_orchestrator import run_full_analysis
    from core.database import get_connection
    from core import provenance
    generate(count=5, seed=42, reset=False)
    summary = run_full_analysis(top_query="아파트 3개")
    assert summary.get("location_analyzed", 0) >= 5

    conn = get_connection()
    n_loc = conn.execute("SELECT COUNT(*) FROM location_scores").fetchone()[0]
    ids = [r["id"] for r in conn.execute(
        "SELECT id FROM items WHERE status='active'").fetchall()]
    conn.close()
    assert n_loc >= 5
    # 모든 활성 물건에 location 출처가 기록되어 있어야 함
    assert all("location" in provenance.get(i)["map"] for i in ids)


def test_location_provenance_logged(monkeypatch):
    """실데이터 모드 + 키 없음 → location mock_fallback 메트릭 적재."""
    import core.config as config
    from modules.location.total_scorer import calculate_location_score
    from core.observability import get_metrics
    monkeypatch.setattr(config, "USE_MOCK_APIS", False)  # 실데이터 모드(키는 없음)
    iid = _mk_item("PROV-LOC-METRIC")
    res = calculate_location_score(iid)
    assert res["source"] == "synthetic"  # 카카오 키 없음 → 폴백
    rows = get_metrics("mock_fallback", hours=24)
    layers = [(r.get("tags") or {}).get("layer") for r in rows]
    assert "location" in layers


def test_no_duplicate_location_calc():
    """같은 물건 2번 분석 시 입지는 1번만 계산(오늘 결과 재사용)."""
    from modules.location.total_scorer import calculate_location_score
    iid = _mk_item("PROV-LOC-DUP")
    first = calculate_location_score(iid, skip_if_fresh=True)
    second = calculate_location_score(iid, skip_if_fresh=True)
    assert first["cached"] is False
    assert second["cached"] is True
    # 캐시 재사용이므로 점수는 동일
    assert first["total"] == second["total"]
