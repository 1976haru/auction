"""
scripts/show_metrics.py
지난 N시간 시스템 메트릭 요약 + 임계값 점검 출력.
사용: python scripts/show_metrics.py [--hours 24]
"""
from __future__ import annotations

import argparse
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

import json  # noqa: E402

from core.observability import get_summary, check_thresholds, get_metrics  # noqa: E402


def _mock_fallback_report(hours: int) -> None:
    """실데이터 모드에서 발생한 mock 폴백을 레이어별로 집계해 경고."""
    rows = get_metrics("mock_fallback", hours=hours)
    if not rows:
        return
    by_layer: dict[str, int] = {}
    for r in rows:
        tags = r.get("tags")
        if isinstance(tags, str):
            try:
                tags = json.loads(tags)
            except Exception:
                tags = {}
        layer = (tags or {}).get("layer", "unknown")
        by_layer[layer] = by_layer.get(layer, 0) + 1

    _KO = {"price": "market_price", "location": "location",
           "rights": "rights", "documents": "documents", "items": "items"}
    detail = ", ".join(f"{_KO.get(k, k)} {v}건" for k, v in sorted(by_layer.items()))
    keys_needed = []
    if by_layer.get("price"):
        keys_needed.append("PUBLIC_DATA_SERVICE_KEY")
    if by_layer.get("location"):
        keys_needed.append("KAKAO_REST_API_KEY")
    print("⚠️ 실데이터 모드인데 mock 폴백 발생: " + detail)
    if keys_needed:
        print(f"   → API 키 확인 필요: {', '.join(keys_needed)}")
    print("-" * 45)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--hours", type=int, default=24)
    args = p.parse_args()

    summary = get_summary(hours=args.hours)
    bar = "=" * 45
    print(bar)
    print(f"시스템 메트릭 ({args.hours}시간)")
    print(bar)
    if not summary:
        print("기록된 메트릭이 없습니다.")
    for name, s in sorted(summary.items()):
        print(f"  {name:<28} count={s['count']:<4} avg={s['avg']} last={s['last']}")
    print("-" * 45)

    _mock_fallback_report(args.hours)

    alerts = check_thresholds()
    if alerts:
        print("임계값 알림:")
        for a in alerts:
            print(f"  [{a['severity'].upper()}] {a['name']}: {a['message']}")
    else:
        print("임계값 알림: 없음 (정상)")
    print(bar)


if __name__ == "__main__":
    main()
