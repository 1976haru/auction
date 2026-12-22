"""
scripts/export_app_data.py
앱(docs/app)이 읽는 docs/app/data/listings.json 을 만든다.

사용
    python scripts/export_app_data.py            # 온비드 + 국토부 실데이터 (PUBLIC_DATA_SERVICE_KEY 필요)
    python scripts/export_app_data.py --sample   # 화면 개발용 가상 물건 (mode=sample 로 표시됨)

실데이터 모드는 실패하면 기존 파일을 건드리지 않고 종료코드 1 로 끝난다.
가상 물건으로 조용히 대체하는 일은 없다.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from core import config  # noqa: E402
from core.logger import log  # noqa: E402
from modules.price import molit_api  # noqa: E402
from modules.public_sale import app_feed, onbid_client  # noqa: E402

OUT = ROOT / "docs" / "app" / "data" / "listings.json"
KST = timezone(timedelta(hours=9))
PAGE_SIZE = 100
MARKET_MONTHS = 6
SCHEMA = 1
RETRY_WAITS = (3, 10)


def _list_page(page: int) -> tuple[list[dict], int]:
    """일시 오류 한 번에 하루치 갱신을 통째로 놓치지 않도록 두 번 더 시도한다."""
    for wait in RETRY_WAITS:
        try:
            return onbid_client.fetch_list_page(page, PAGE_SIZE)
        except onbid_client.OnbidApiError as e:
            log.warning(f"[앱데이터] 목록 {page}쪽 재시도: {e}")
            time.sleep(wait)
    return onbid_client.fetch_list_page(page, PAGE_SIZE)


def collect_raw(max_items: int) -> tuple[list[dict], int]:
    """목록 전체를 페이지 단위로 수집. 첫 페이지부터 실패하면 예외."""
    rows: list[dict] = []
    seen: set[str] = set()
    page, total = 1, 0
    while len(rows) < max_items:
        items, total = _list_page(page)
        if not items:
            break
        for it in items:
            key = f"{it.get('cltrMngNo')}_{it.get('pbctCdtnNo')}"
            if key not in seen:
                seen.add(key)
                rows.append(it)
        if page * PAGE_SIZE >= total:
            break
        page += 1
    return rows[:max_items], total


class MarketLookup:
    """시군구·종류·월 단위로 실거래를 한 번만 받아 재사용한다."""

    def __init__(self, max_calls: int):
        self.calls_left = max_calls
        self.cache: dict[tuple[str, str], list[dict] | None] = {}

    def _trades(self, code: str, item_type: str) -> list[dict] | None:
        key = (code, item_type)
        if key not in self.cache:
            if self.calls_left < MARKET_MONTHS:
                return None
            self.calls_left -= MARKET_MONTHS
            try:
                self.cache[key] = [
                    t for ym in molit_api.recent_months(MARKET_MONTHS)
                    for t in molit_api.fetch_trades_strict(code, ym, item_type)
                ]
            except molit_api.MolitApiError as e:
                log.warning(f"[앱데이터] 실거래 {code}/{item_type} 실패: {e}")
                self.cache[key] = None
        return self.cache[key]

    def __call__(self, raw: dict) -> dict | None:
        item_type = onbid_client.normalize_type(raw)
        code = app_feed.lawd_code(raw)
        if item_type not in molit_api.ENDPOINTS or not code:
            return None
        trades = self._trades(code, item_type)
        if not trades:
            return None
        found = molit_api.summarize_similar(
            trades, dong=str(raw.get("lctnEmdNm") or ""),
            area_m2=onbid_client.parse_num(raw.get("bldSqms")))
        if not found:
            return None
        # 국토부는 만원, 앱은 원 단위
        return {**{k: found[k] * 10000 for k in ("median", "low", "high")},
                "count": found["count"], "lastDate": found["last_date"], "months": MARKET_MONTHS}


def build_payload(raws: list[dict], details: dict[str, dict], market, *, mode: str,
                  total: int, now: datetime | None = None) -> dict:
    now = now or datetime.now(KST)
    items = []
    for raw in raws:
        key = f"{raw.get('cltrMngNo')}_{raw.get('pbctCdtnNo')}"
        rec = app_feed.build_record(raw, details.get(key), market(raw) if market else None)
        if rec and rec["end"] >= now.strftime("%Y-%m-%dT%H:%M")[:len(rec["end"])]:
            items.append(rec)
    items.sort(key=lambda r: r["end"])
    return {
        "schema": SCHEMA,
        "mode": mode,
        "generatedAt": now.isoformat(timespec="minutes"),
        "source": "한국자산관리공사 온비드, 국토교통부 실거래가 (공공데이터포털)",
        "totalAtSource": total,
        "items": items,
    }


def export_real(max_items: int, max_details: int, max_market_calls: int) -> dict:
    raws, total = collect_raw(max_items)
    if not raws:
        raise onbid_client.OnbidApiError("물건 목록이 비어 있음")
    # 마감이 가까운 물건부터 상세 호출 한도를 쓴다
    raws.sort(key=lambda r: str(r.get("cltrBidEndDt") or "9"))
    details: dict[str, dict] = {}
    failures = 0
    for raw in raws[:max_details]:
        try:
            d = onbid_client.fetch_detail(str(raw.get("cltrMngNo")), raw.get("pbctCdtnNo"))
        except onbid_client.OnbidApiError as e:
            failures += 1
            log.warning(f"[앱데이터] 상세 실패 {raw.get('cltrMngNo')}: {e}")
            if failures >= 10 and not details:
                log.error("[앱데이터] 상세 API 가 계속 실패해 중단합니다. 활용신청 여부를 확인하세요.")
                break
            continue
        if d:
            details[f"{raw.get('cltrMngNo')}_{raw.get('pbctCdtnNo')}"] = d
    return build_payload(raws, details, MarketLookup(max_market_calls), mode="live", total=total)


def write(payload: dict, out: Path = OUT) -> None:
    out.parent.mkdir(parents=True, exist_ok=True)
    # 소개 화면은 전체 목록 대신 작은 meta.json 만 읽는다
    meta = {"mode": payload["mode"], "generatedAt": payload["generatedAt"], "count": len(payload["items"])}
    for path, data in ((out, payload), (out.with_name("meta.json"), meta)):
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        os.replace(tmp, path)


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--sample", action="store_true", help="가상 물건으로 생성 (화면 개발용)")
    p.add_argument("--max-items", type=int, default=2000)
    # 개발계정은 API 별 하루 1,000건. 재실행 여유를 두고 절반씩만 쓴다
    p.add_argument("--max-details", type=int, default=500)
    p.add_argument("--max-market-calls", type=int, default=480)
    args = p.parse_args()

    if args.sample:
        from scripts.app_sample import sample_payload
        payload = sample_payload()
    else:
        if not config.PUBLIC_DATA_KEY:
            print("[중단] PUBLIC_DATA_SERVICE_KEY 가 없습니다. 기존 파일은 그대로 둡니다.")
            return 1
        try:
            payload = export_real(args.max_items, args.max_details, args.max_market_calls)
        except onbid_client.OnbidApiError as e:
            print(f"[중단] 온비드 수집 실패: {e}. 기존 파일은 그대로 둡니다.")
            return 1
        if not payload["items"]:
            print("[중단] 입찰 가능한 물건이 0건입니다. 기존 파일은 그대로 둡니다.")
            return 1
    write(payload)
    n = payload["items"]
    print(f"[완료] mode={payload['mode']} 물건 {len(n)}건, 시세 {sum(bool(i['market']) for i in n)}건 -> {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
