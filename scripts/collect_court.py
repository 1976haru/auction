"""
scripts/collect_court.py
법원 부동산 매각공고 목록을 한 번 받아 이 컴퓨터(data/court/)에만 저장한다.

사용
    python scripts/collect_court.py            # 서울 5개 법원
    python scripts/collect_court.py --others   # 나머지 55개 법원 (한 시간 안팎)
    python scripts/collect_court.py --merge    # 받아 둔 두 파일을 정리해 all.json 으로 합침 (접속 없음)
    python scripts/collect_court.py --daily    # 60개 법원 매일 시험. 첫날부터 7일이 지나면 스스로 멈춘다
    python scripts/collect_court.py --stats    # 법원 공식 매각통계 (docs/app/data/stats.json)

- 접속이 막히면 data/court/BLOCKED 를 남기고, 사람이 지우기 전에는 다시 접속하지 않는다.
- 하루에 한 번만 실행된다. 실패한 날도 다시 시도하지 않는다.
- 결과 파일은 git 에 올라가지 않고, 앱에 자동으로 들어가지도 않는다.
"""
from __future__ import annotations

import json
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from modules.auction import court_notice as cn  # noqa: E402

OUT = ROOT / "data" / "court"


BLOCKED = OUT / "BLOCKED"
TRIAL_DAYS = 7


def _write(path: Path, data) -> None:
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    tmp.replace(path)


def daily(now: datetime) -> int:
    (OUT / "history").mkdir(parents=True, exist_ok=True)
    start_file, day = OUT / "trial_start.txt", now.strftime("%Y-%m-%d")
    if not start_file.exists():
        start_file.write_text(day, encoding="utf-8")
    if day >= (datetime.fromisoformat(start_file.read_text(encoding="utf-8")) + timedelta(days=TRIAL_DAYS)).strftime("%Y-%m-%d"):
        print("[중단] 7일 시험이 끝났습니다.")
        return 1
    mark = OUT / "last_run_daily.txt"
    if mark.exists() and mark.read_text(encoding="utf-8") == day:
        print("[중단] 오늘은 이미 실행했습니다.")
        return 1
    mark.write_text(day, encoding="utf-8")
    began, error = time.monotonic(), ""
    try:
        items, stat = cn.collect({**cn.SEOUL, **cn.OTHERS}, now=now, limit=1500)
    except cn.CourtBlocked as e:
        (items, stat), error = e.partial, str(e)
        BLOCKED.write_text(f"{now.isoformat(timespec='minutes')} {error}", encoding="utf-8")
    line = {"day": day, "minutes": round((time.monotonic() - began) / 60, 1), "items": len(items), "error": error, **stat}
    if not error:
        olds = sorted(p for p in (OUT / "history").glob("*.json") if p.stem < day)
        before = json.loads(olds[-1].read_text(encoding="utf-8")) if olds else None
        diff = cn.changes(before, items, now) if before else {}
        line.update({k: v if isinstance(v, int) else len(v) for k, v in diff.items()})
        _write(OUT / "changes.json", {"day": day, **diff})
        if before and (OUT / "all.json").exists():
            old = json.loads((OUT / "all.json").read_text(encoding="utf-8"))["items"]
            with (OUT / "cases.jsonl").open("a", encoding="utf-8") as f:
                f.writelines(json.dumps(c, ensure_ascii=False) + "\n" for c in cn.closed(old, items, now))
        _write(OUT / "history" / f"{day}.json", {i["id"]: [i["min"], i["end"], i["fail"]] for i in items})
        _write(OUT / "all.json", {"schema": 1, "mode": "live", "generatedAt": now.isoformat(timespec="minutes"),
                                  "source": "대한민국 법원 법원경매정보 (courtauction.go.kr)", "totalAtSource": stat["expected"], "items": items})
    with (OUT / "daily.log").open("a", encoding="utf-8") as f:
        f.write(json.dumps(line, ensure_ascii=False) + "\n")
    print(line)
    return 1 if error else 0


def stats(now: datetime) -> int:
    last = now.replace(day=1) - timedelta(days=1)
    period = (f"{last.year - (last.month < 12)}{last.month % 12 + 1:02d}", last.strftime("%Y%m"))
    try:
        sido = cn.fetch_stats(period)
    except cn.CourtBlocked as e:
        BLOCKED.write_text(f"{now.isoformat(timespec='minutes')} {e}", encoding="utf-8")
        print(f"[중단] {e}. 우회하거나 다시 시도하지 않습니다.")
        return 1
    items = json.loads((OUT / "all.json").read_text(encoding="utf-8"))["items"]
    _write(ROOT / "docs" / "app" / "data" / "stats.json", {
        "schema": 1, "period": list(period), "source": "대한민국 법원 법원경매정보 용도별 매각통계",
        "sido": sido, "drop": cn.drop_rates(items)})
    print(f"[완료] {period} 지역 {len(sido)}곳")
    return 0


def merge() -> int:
    parts = [json.loads((OUT / f"{n}.json").read_text(encoding="utf-8")) for n in ("seoul", "others")]
    raw = {i["id"]: i for p in parts for i in p["items"]}
    items = sorted((t for i in raw.values() if (t := cn.tidy(i))), key=lambda r: (r["end"], r["id"]))
    payload = {**parts[0], "generatedAt": min(p["generatedAt"] for p in parts),
               "totalAtSource": sum(p["totalAtSource"] for p in parts), "items": items}
    (OUT / "all.json").write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"[완료] {len(raw)}건을 정리해 {len(items)}건")
    return 0


def main() -> int:
    if "--merge" in sys.argv[1:]:
        return merge()
    now = datetime.now(cn.KST)
    if BLOCKED.exists():
        print(f"[중단] 접속이 막힌 기록이 있습니다: {BLOCKED.read_text(encoding='utf-8')}")
        return 1
    if "--stats" in sys.argv[1:]:
        return stats(now)
    if "--daily" in sys.argv[1:]:
        return daily(now)
    OUT.mkdir(parents=True, exist_ok=True)
    others = "--others" in sys.argv[1:]
    courts, limit, name = (cn.OTHERS, 800, "others") if others else (cn.SEOUL, cn.MAX_REQUESTS, "seoul")
    mark = OUT / ("last_run_others.txt" if others else "last_run.txt")
    if mark.exists() and mark.read_text(encoding="utf-8")[:10] == now.strftime("%Y-%m-%d"):
        print("[중단] 오늘은 이미 실행했습니다.")
        return 1
    mark.write_text(now.isoformat(timespec="seconds"), encoding="utf-8")
    try:
        items, stat = cn.collect(courts, now=now, limit=limit, progress=lambda m: print(m, flush=True))
    except cn.CourtBlocked as e:
        BLOCKED.write_text(f"{now.isoformat(timespec='minutes')} {e}", encoding="utf-8")
        print(f"[중단] {e}. 우회하거나 다시 시도하지 않습니다.")
        items, stat = e.partial
        if not items:
            return 1
    payload = {"schema": 1, "mode": "live", "generatedAt": now.isoformat(timespec="minutes"),
               "source": "대한민국 법원 법원경매정보 (courtauction.go.kr)", "totalAtSource": stat["expected"], "items": items}
    (OUT / f"{name}.json").write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"[완료] 물건 {len(items)}건, {stat}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
