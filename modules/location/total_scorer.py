"""
modules/location/total_scorer.py
5축 통합 입지 점수 계산 + location_scores 테이블 저장.
"""
from __future__ import annotations

import json

from core.database import get_connection, init_db
from core.logger import log
from modules.location.geocoder import geocode
from modules.location.transit_scorer import score_transit
from modules.location.school_scorer import score_school
from modules.location.amenity_scorer import score_amenity
from modules.location.development_scorer import score_development
from modules.location.environment_scorer import score_environment


def _grade(total: float) -> str:
    if total >= 80:
        return "우량 입지"
    if total >= 60:
        return "양호"
    if total >= 40:
        return "보통"
    return "주의"


def _fresh_today(item_id: int) -> bool:
    """오늘 계산된 location_scores 레코드가 이미 있으면 True (중복 계산 방지)."""
    conn = get_connection()
    row = conn.execute(
        "SELECT 1 FROM location_scores WHERE item_id=? "
        "AND date(created_at)=date('now','localtime') LIMIT 1",
        (item_id,),
    ).fetchone()
    conn.close()
    return row is not None


def calculate_location_score(item_id: int, item_info: dict | None = None,
                             skip_if_fresh: bool = False) -> dict:
    """item 주소로 5축 점수 산출 후 location_scores 저장.

    skip_if_fresh=True 이고 오늘 계산된 결과가 있으면 재계산 없이 캐시 반환
    (일별 파이프라인 ↔ v2 orchestrator 중복 계산 방지).

    Returns: {transit, school, amenity, development, environment, total,
              grade, nearest_subway, school_district, development_news,
              source, cached, ...}
    """
    if skip_if_fresh and _fresh_today(item_id):
        cached = get_location_score(item_id)
        if cached:
            cached["cached"] = True
            try:
                from core import provenance
                cached["source"] = provenance.get(item_id)["map"].get("location", "synthetic")
            except Exception:
                cached["source"] = "synthetic"
            return cached

    if item_info is None:
        conn = get_connection()
        row = conn.execute("SELECT * FROM items WHERE id=?", (item_id,)).fetchone()
        conn.close()
        item_info = dict(row) if row else {}

    address = item_info.get("address_full") or item_info.get("address_gu") or ""
    sigungu = item_info.get("address_gu") or ""

    raw_coords = geocode(address)
    coords = raw_coords or (37.5, 127.0)
    lat, lng = coords

    # 데이터 출처: 실제 카카오 지오코딩이 일어났는지
    try:
        from modules.location._mockutil import use_real_kakao
        loc_source = "real" if (use_real_kakao() and raw_coords is not None) else "synthetic"
    except Exception:
        loc_source = "synthetic"

    transit = score_transit(lat, lng)
    school = score_school(lat, lng, address)
    amenity = score_amenity(lat, lng)
    development = score_development(address, sigungu)
    environment = score_environment(lat, lng)

    total = (transit["score"] + school["score"] + amenity["score"]
             + development["score"] + environment["score"])
    grade = _grade(total)

    detail = {
        "transit": transit, "school": school, "amenity": amenity,
        "development": development, "environment": environment,
    }

    init_db()
    conn = get_connection()
    conn.execute("DELETE FROM location_scores WHERE item_id=?", (item_id,))
    conn.execute(
        """INSERT INTO location_scores
           (item_id, latitude, longitude, transit, school, amenity, development,
            environment, total, grade, nearest_subway, school_district,
            development_news, detail_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (item_id, lat, lng, transit["score"], school["score"], amenity["score"],
         development["score"], environment["score"], total, grade,
         transit["nearest_subway"], school["school_district"],
         development["development_news"], json.dumps(detail, ensure_ascii=False)),
    )
    conn.commit()
    conn.close()

    try:
        from core import provenance
        provenance.mark(item_id, "location", loc_source)
    except Exception as e:  # noqa: BLE001
        log.warning(f"[location] provenance 기록 실패: {e}")

    result = {
        "item_id": item_id,
        "source": loc_source,
        "cached": False,
        "transit": transit["score"], "school": school["score"],
        "amenity": amenity["score"], "development": development["score"],
        "environment": environment["score"],
        "total": total, "grade": grade,
        "nearest_subway": transit["nearest_subway"],
        "school_district": school["school_district"],
        "development_news": development["development_news"],
        "detail": detail,
    }
    log.info(
        f"[location] item_id={item_id} -> 입지 {total}/100 ({grade}) "
        f"[교통 {transit['score']}/학군 {school['score']}/생활 {amenity['score']}/"
        f"개발 {development['score']}/환경 {environment['score']}]"
    )
    return result


def analyze_all(skip_if_fresh: bool = True) -> int:
    """활성 물건 전체에 대해 입지 스코어링 실행(일별 파이프라인용).

    skip_if_fresh=True: 오늘 이미 계산된 물건은 건너뛴다(중복 방지).
    """
    init_db()
    conn = get_connection()
    rows = conn.execute("SELECT id FROM items WHERE status='active'").fetchall()
    conn.close()
    n = 0
    for r in rows:
        try:
            calculate_location_score(int(r["id"]), skip_if_fresh=skip_if_fresh)
            n += 1
        except Exception as e:  # noqa: BLE001
            log.warning(f"[location] item_id={r['id']} 입지 분석 실패: {e}")
    return n


def get_location_score(item_id: int) -> dict | None:
    conn = get_connection()
    row = conn.execute(
        "SELECT * FROM location_scores WHERE item_id=?", (item_id,)
    ).fetchone()
    conn.close()
    if not row:
        return None
    out = dict(row)
    if out.get("detail_json"):
        try:
            out["detail"] = json.loads(out["detail_json"])
        except Exception:
            pass
    return out
