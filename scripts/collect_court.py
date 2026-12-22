"""
scripts/collect_court.py
서울 5개 법원의 부동산 매각공고 목록을 한 번 받아 이 컴퓨터(data/court/)에만 저장한다.

사용
    python scripts/collect_court.py

- 하루에 한 번만 실행된다. 실패한 날도 다시 시도하지 않는다.
- 결과 파일은 git 에 올라가지 않고, 앱에 자동으로 들어가지도 않는다.
"""
from __future__ import annotations

import json
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from modules.auction import court_notice as cn  # noqa: E402

OUT = ROOT / "data" / "court"


def main() -> int:
    now = datetime.now(cn.KST)
    OUT.mkdir(parents=True, exist_ok=True)
    mark = OUT / "last_run.txt"
    if mark.exists() and mark.read_text(encoding="utf-8")[:10] == now.strftime("%Y-%m-%d"):
        print("[중단] 오늘은 이미 실행했습니다.")
        return 1
    mark.write_text(now.isoformat(timespec="seconds"), encoding="utf-8")
    try:
        items, stat = cn.collect(cn.SEOUL, now=now, progress=lambda m: print(m, flush=True))
    except cn.CourtBlocked as e:
        print(f"[중단] {e}. 우회하거나 다시 시도하지 않습니다.")
        return 1
    payload = {"schema": 1, "mode": "live", "generatedAt": now.isoformat(timespec="minutes"),
               "source": "대한민국 법원 법원경매정보 (courtauction.go.kr)", "totalAtSource": stat["expected"], "items": items}
    (OUT / "seoul.json").write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"[완료] 물건 {len(items)}건, {stat}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
