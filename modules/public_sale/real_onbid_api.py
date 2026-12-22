"""
modules/public_sale/real_onbid_api.py
온비드 공매 실 API 어댑터.

mock_onbid_api 와 동일한 시그니처:
    list_public_sale_items(count, seed) -> list[dict]
    get_public_sale_detail(mgmt_no, seed) -> dict

내부적으로 modules.public_sale.onbid_client 의 fetch_public_sale_list 사용.
키 없으면 빈 리스트.
"""
from __future__ import annotations

from core.config import PUBLIC_DATA_KEY, TARGET_REGIONS
from core.logger import log


def list_public_sale_items(count: int = 50, seed: int | None = None) -> list[dict]:
    """실 온비드 API 호출. mock과 호환되는 dict 스키마로 변환."""
    if not PUBLIC_DATA_KEY:
        log.warning("[onbid_real] PUBLIC_DATA_KEY 없음 -> 빈 결과")
        return []
    from modules.public_sale.onbid_client import fetch_public_sale_list, to_db_item

    out: list[dict] = []
    per_region = max(10, count // max(len(TARGET_REGIONS), 1))
    for region in TARGET_REGIONS:
        for raw in fetch_public_sale_list(region=region, page_size=per_region):
            out.append(to_db_item(raw))
        if len(out) >= count:
            break
    log.info(f"[onbid_real] 총 {len(out)}건 (real API)")
    return out[:count]


def get_public_sale_detail(mgmt_no: str, seed: int | None = None) -> dict:
    """실 온비드 물건상세 조회."""
    if not PUBLIC_DATA_KEY:
        return {"mgmt_no": mgmt_no, "memo": "(real) 키 없음"}
    from modules.public_sale.onbid_client import OnbidApiError, fetch_detail
    try:
        return {"mgmt_no": mgmt_no, **fetch_detail(mgmt_no)}
    except OnbidApiError as e:
        log.warning(f"[onbid_real] 상세 조회 실패: {e}")
        return {"mgmt_no": mgmt_no, "memo": "(real) 상세 조회 실패"}
