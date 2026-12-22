"""
modules/price/molit_api.py
국토교통부 매매 실거래가 API 클라이언트 (공공데이터포털, 무료 / 이용허락범위 제한 없음).

- 아파트        https://www.data.go.kr/data/15126468/openapi.do
- 연립·다세대   https://www.data.go.kr/data/15126467/openapi.do
- 오피스텔      https://www.data.go.kr/data/15126464/openapi.do
응답 태그는 영문(aptNm, excluUseAr, dealAmount ...)이고 금액 단위는 만원이다.
"""
from __future__ import annotations

import re
import statistics
import xml.etree.ElementTree as ET
from datetime import date
from urllib.parse import unquote

import requests

from core.config import PUBLIC_DATA_KEY
from core.logger import log

_BASE = "https://apis.data.go.kr/1613000"
APT_URL = f"{_BASE}/RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev"
VILLA_URL = f"{_BASE}/RTMSDataSvcRHTrade2/getRTMSDataSvcRHTrade2"
OFFI_URL = f"{_BASE}/RTMSDataSvcOffiTrade/getRTMSDataSvcOffiTrade"

# 물건종류 → (엔드포인트, 단지명 태그)
ENDPOINTS = {
    "아파트": (APT_URL, "aptNm"),
    "빌라": (VILLA_URL, "mhouseNm"),
    "오피스텔": (OFFI_URL, "offiNm"),
}
PAGE_SIZE = 1000


class MolitApiError(RuntimeError):
    """실거래가 API 호출 실패. 메시지에 인증키가 섞이지 않도록 만든다."""


_REGION_CODES = {
    ("서울특별시", "강남구"): "11680",
    ("서울특별시", "마포구"): "11440",
    ("서울특별시", "성동구"): "11200",
    ("서울특별시", "서초구"): "11650",
    ("서울특별시", "송파구"): "11710",
    ("서울특별시", "노원구"): "11350",
    ("서울특별시", "강동구"): "11740",
    ("서울특별시", "용산구"): "11170",
    ("서울특별시", "영등포구"): "11560",
    ("서울특별시", "관악구"): "11620",
    ("경기도", "수원시"): "41110",
    ("경기도", "성남시"): "41130",
    ("경기도", "고양시"): "41280",
}


def get_region_code(si: str, gu: str) -> str:
    """시·구 이름 → 법정동 시군구 코드 5자리 (주소만 있을 때 쓰는 간략 매핑).

    온비드 물건은 PNU 앞 5자리가 곧 시군구 코드라 이 매핑이 필요 없다.
    """
    return _REGION_CODES.get((si, gu), "")


def recent_months(count: int, today: date | None = None) -> list[str]:
    """이번 달부터 거꾸로 count 개월의 'YYYYMM'."""
    d = today or date.today()
    base = d.year * 12 + d.month - 1
    return [f"{(base - i) // 12}{(base - i) % 12 + 1:02d}" for i in range(count)]


def parse_trades(xml_text: str, name_tag: str) -> list[dict]:
    """응답 XML → 거래 목록. 해제(취소)된 거래는 제외한다."""
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        raise MolitApiError("XML 이 아닌 응답") from None
    code = (root.findtext(".//resultCode") or root.findtext(".//returnReasonCode") or "").strip()
    if code not in ("00", "000"):
        msg = root.findtext(".//resultMsg") or root.findtext(".//returnAuthMsg") or ""
        raise MolitApiError(f"resultCode={code or '없음'} {msg}".strip())

    out = []
    for item in root.iter("item"):
        def g(tag: str) -> str:
            return (item.findtext(tag) or "").strip()

        if g("cdealType").upper() == "O":
            continue
        try:
            price = int(re.sub(r"[,\s]", "", g("dealAmount")))
            out.append({
                "complex_name": g(name_tag),
                "area_m2": float(g("excluUseAr") or 0),
                "trade_price": price,
                "trade_date": f"{int(g('dealYear')):04d}-{int(g('dealMonth')):02d}-{int(g('dealDay')):02d}",
                "floor": g("floor"),
                "address_dong": g("umdNm"),
                "jibun": g("jibun"),
            })
        except ValueError:
            continue
    return out


def fetch_trades_strict(region_code: str, ym: str, item_type: str = "아파트") -> list[dict]:
    """한 시군구·한 달의 매매 실거래. 실패하면 MolitApiError."""
    if item_type not in ENDPOINTS:
        raise MolitApiError(f"지원하지 않는 물건종류: {item_type}")
    url, name_tag = ENDPOINTS[item_type]
    params = {
        "serviceKey": unquote(PUBLIC_DATA_KEY or "").strip(),
        "LAWD_CD": region_code,
        "DEAL_YMD": ym,
        "numOfRows": PAGE_SIZE,
        "pageNo": 1,
    }
    try:
        resp = requests.get(url, params=params, timeout=20)
    except requests.RequestException as e:
        # 예외 문자열에는 인증키가 포함된 URL 이 들어 있어 종류만 남긴다
        raise MolitApiError(f"네트워크 오류: {type(e).__name__}") from None
    if resp.status_code != 200:
        raise MolitApiError(f"HTTP {resp.status_code}")
    return parse_trades(resp.text, name_tag)


def fetch_apt_trades(region_code: str, ym: str, item_type: str = "아파트") -> list[dict]:
    """기존 호출부 호환용. 실패 시 로그를 남기고 빈 리스트."""
    if not PUBLIC_DATA_KEY:
        log.warning("[실거래가] PUBLIC_DATA_KEY 없음 — 빈 결과 반환")
        return []
    try:
        trades = fetch_trades_strict(region_code, ym, item_type)
    except MolitApiError as e:
        log.error(f"[실거래가] API 오류: {e}")
        return []
    log.info(f"[실거래가] {item_type} {region_code}/{ym} → {len(trades)}건")
    return trades


def summarize_similar(trades: list[dict], *, dong: str, area_m2: float,
                      min_count: int = 3) -> dict | None:
    """같은 동 + 면적 ±15% 거래의 중앙값. 표본이 부족하면 None (추정하지 않는다)."""
    if area_m2 <= 0 or not dong:
        return None
    same = [
        t for t in trades
        if t["trade_price"] > 0
        and t["address_dong"].split()[-1:] == dong.split()[-1:]
        and abs(t["area_m2"] - area_m2) <= area_m2 * 0.15
    ]
    if len(same) < min_count:
        return None
    prices = [t["trade_price"] for t in same]
    return {
        "median": int(statistics.median(prices)),
        "low": min(prices),
        "high": max(prices),
        "count": len(prices),
        "last_date": max(t["trade_date"] for t in same),
    }
