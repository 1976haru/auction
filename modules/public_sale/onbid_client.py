"""
modules/public_sale/onbid_client.py
온비드(한국자산관리공사) 부동산 공매 공식 OpenAPI 클라이언트.

사용 API (공공데이터포털, 무료 / 이용허락범위 제한 없음)
- 물건목록 https://www.data.go.kr/data/15157207/openapi.do
- 물건상세 https://www.data.go.kr/data/15157247/openapi.do
두 API 모두 각각 활용신청이 필요하다 (인증키는 공용).
"""
from __future__ import annotations

import json
import re
from typing import Any
from urllib.parse import unquote

import requests

from core.config import PUBLIC_DATA_KEY, TARGET_REGIONS
from core.database import upsert_item
from core.logger import log

LIST_URL = "https://apis.data.go.kr/B010003/OnbidRlstListSrvc2/getRlstCltrList2"
DETAIL_URL = "https://apis.data.go.kr/B010003/OnbidRlstDtlSrvc2/getRlstDtlInf2"

# 부동산이 나올 수 있는 재산유형 (0004 불용품 제외). 필수 파라미터라 비울 수 없다.
PROPERTY_KINDS = "0007,0010,0005,0002,0003,0006,0008,0011,0013"
DISPOSAL_SALE = "0001"  # 매각 (0002 = 임대)
OK_CODES = {"00", "000", "0000"}


class OnbidApiError(RuntimeError):
    """온비드 API 호출 실패. 메시지에 인증키가 섞이지 않도록 만든다."""


def decoded_key(key: str | None) -> str:
    """포털의 Encoding 키를 넣어도 requests 가 이중 인코딩하지 않게 되돌린다."""
    return unquote(key or "").strip()


def _as_list(node: Any) -> list[dict]:
    if isinstance(node, dict):
        return [node]
    if isinstance(node, list):
        return [n for n in node if isinstance(n, dict)]
    return []


def parse_response(data: Any) -> tuple[list[dict], int]:
    """응답 JSON → (물건 목록, 전체 건수). response 래퍼가 있어도 없어도 처리한다."""
    if not isinstance(data, dict):
        raise OnbidApiError("응답이 JSON 객체가 아님")
    root = data.get("response") if isinstance(data.get("response"), dict) else data
    header = root.get("header") or {}
    code = str(header.get("resultCode", "")).strip()
    if code not in OK_CODES:
        raise OnbidApiError(f"resultCode={code or '없음'} {header.get('resultMsg', '')}".strip())
    body = root.get("body") or {}
    items = body.get("items") or {}
    if isinstance(items, dict):
        items = items.get("item")
    try:
        total = int(body.get("totalCount") or 0)
    except (TypeError, ValueError):
        total = 0
    return _as_list(items), total


def _call(url: str, params: dict) -> tuple[list[dict], int]:
    query = {"serviceKey": decoded_key(PUBLIC_DATA_KEY), "resultType": "json", **params}
    try:
        resp = requests.get(url, params=query, timeout=20)
    except requests.RequestException as e:
        # 예외 문자열에는 인증키가 포함된 URL 이 들어 있어 종류만 남긴다
        raise OnbidApiError(f"네트워크 오류: {type(e).__name__}") from None
    if resp.status_code != 200:
        raise OnbidApiError(f"HTTP {resp.status_code}")
    try:
        data = resp.json()
    except ValueError:
        # 키 미등록/한도 초과는 resultType 과 무관하게 XML 로 온다
        m = re.search(r"<(?:returnAuthMsg|errMsg|resultMsg)>([^<]+)<", resp.text or "")
        raise OnbidApiError(m.group(1) if m else "JSON 이 아닌 응답") from None
    return parse_response(data)


def fetch_list_page(page: int = 1, page_size: int = 100, *, region: str = "",
                    negotiable: str = "N") -> tuple[list[dict], int]:
    """부동산 매각 물건 한 페이지. 실패하면 OnbidApiError."""
    params = {
        "pageNo": page,
        "numOfRows": page_size,
        "prptDivCd": PROPERTY_KINDS,
        "pvctTrgtYn": negotiable,
        "dspsMthodCd": DISPOSAL_SALE,
    }
    if region:
        params["lctnSdnm"] = region
    return _call(LIST_URL, params)


def fetch_detail(mgmt_no: str, condition_no: Any = None) -> dict:
    """물건 상세 1건. 없으면 빈 dict, 실패하면 OnbidApiError."""
    params = {"pageNo": 1, "numOfRows": 10, "cltrMngNo": mgmt_no}
    if condition_no:
        params["pbctCdtnNo"] = condition_no
    items, _ = _call(DETAIL_URL, params)
    return items[0] if items else {}


def fetch_public_sale_list(region: str = "", item_type: str = "",
                           page: int = 1, page_size: int = 20) -> list[dict]:
    """기존 호출부 호환용. 실패 시 로그를 남기고 빈 리스트."""
    if not PUBLIC_DATA_KEY:
        log.warning("[공매] PUBLIC_DATA_KEY 없음 — 빈 결과")
        return []
    try:
        items, total = fetch_list_page(page, page_size, region=region)
    except OnbidApiError as e:
        log.error(f"[공매] API 오류: {e}")
        return []
    if item_type:
        items = [i for i in items if item_type in str(i.get("cltrUsgSclsCtgrNm") or "")]
    log.info(f"[공매] 목록 조회: {len(items)}건 (전체 {total}건)")
    return items


def parse_won(val: Any) -> int:
    """금액(원) → 정수. '비공개' 등 숫자가 아니면 0."""
    if val is None or isinstance(val, bool):
        return 0
    if isinstance(val, (int, float)):
        return int(val)
    digits = re.sub(r"[,\s원]", "", str(val))
    return int(float(digits)) if re.fullmatch(r"\d+(\.\d+)?", digits) else 0


def _parse_price(val: Any) -> int:
    """금액(원) → 만원 단위 정수 (DB 단위)."""
    return parse_won(val) // 10000


def parse_num(val: Any) -> float:
    try:
        return float(str(val).replace(",", ""))
    except (TypeError, ValueError):
        return 0.0


def parse_dt(val: Any) -> str:
    """yyyyMMdd[HHmm] → 'YYYY-MM-DD[THH:MM]'. 형식이 다르면 빈 문자열."""
    s = re.sub(r"\D", "", str(val or ""))
    if len(s) < 8:
        return ""
    out = f"{s[:4]}-{s[4:6]}-{s[6:8]}"
    return f"{out}T{s[8:10]}:{s[10:12]}" if len(s) >= 12 else out


_TYPE_RULES = (
    ("아파트", "아파트"), ("오피스텔", "오피스텔"),
    ("다세대", "빌라"), ("연립", "빌라"), ("빌라", "빌라"), ("도시형", "빌라"),
    ("다가구", "단독주택"), ("단독", "단독주택"), ("주택", "단독주택"),
)


def normalize_type(raw: dict) -> str:
    """온비드 용도 분류명 → 앱 공통 물건종류."""
    small = str(raw.get("cltrUsgSclsCtgrNm") or "")
    mid = str(raw.get("cltrUsgMclsCtgrNm") or "")
    for key, label in _TYPE_RULES:
        if key in small:
            return label
    if "토지" in mid or parse_num(raw.get("bldSqms")) == 0 and parse_num(raw.get("landSqms")) > 0:
        return "토지"
    if any(k in mid + small for k in ("상가", "근린", "업무", "판매", "숙박", "점포")):
        return "상가"
    if any(k in mid + small for k in ("공장", "창고", "산업")):
        return "공장/창고"
    return "기타"


def to_db_item(raw: dict) -> dict:
    """목록 응답 1건 → items 테이블 스키마 (금액은 만원)."""
    si, gu, dong = (str(raw.get(k) or "") for k in ("lctnSdnm", "lctnSggnm", "lctnEmdNm"))
    start = parse_dt(raw.get("cltrBidBgngDt"))[:10]
    end = parse_dt(raw.get("cltrBidEndDt"))[:10]
    return {
        "source": "public_sale",
        "case_no": None,
        "mgmt_no": str(raw.get("cltrMngNo") or ""),
        "item_type": normalize_type(raw),
        "address_full": str(raw.get("onbidCltrNm") or " ".join(x for x in (si, gu, dong) if x)),
        "address_si": si,
        "address_gu": gu,
        "address_dong": dong,
        "address_detail": "",
        "appraisal_price": _parse_price(raw.get("apslEvlAmt")),
        "min_bid_price": _parse_price(raw.get("lowstBidPrcIndctCont")),
        "fail_count": int(parse_num(raw.get("usbdNft"))),
        "area_m2": parse_num(raw.get("bldSqms")) or parse_num(raw.get("landSqms")),
        "floor": "",
        "total_floor": "",
        "bid_date": f"{start}~{end}" if start and end else start or end,
        "status": "active",
        "court_name": None,
        "raw_json": json.dumps(raw, ensure_ascii=False),
    }


def parse_and_save_item(raw: dict) -> int | None:
    """API 응답 → 정규화 → DB 저장. item_id 반환"""
    try:
        return upsert_item(to_db_item(raw))
    except Exception as e:  # noqa: BLE001
        log.error(f"[공매] 저장 오류: {type(e).__name__} / 관리번호={raw.get('cltrMngNo')}")
        return None


def collect_public_sales() -> int:
    """관심 지역 기준으로 공매 수집 후 DB 저장"""
    saved = 0
    for region in TARGET_REGIONS:
        for raw in fetch_public_sale_list(region=region, page_size=30):
            if parse_and_save_item(raw):
                saved += 1
    log.info(f"[공매] 총 {saved}건 저장 완료")
    return saved
