"""
core/units.py
금액 단위 변환 단일 진입점 (블록 19 정합성 강화).

규칙(메모리 price-unit-convention 과 정합):
- items 테이블의 가격 컬럼(appraisal_price/min_bid_price)은 '만원' 단위
- v2 금융/시나리오 모듈 내부 계산은 '원'(₩) 단위
- 경계에서 WON_PER_MAN(10,000) 으로 환산한다 (틀리면 0이 4개 어긋나 ROE/세금 대폭 오류)

기존에 흩어져 있던 변환 로직(modules.scenarios._common.WON_PER_MAN 등)을
이 모듈로 통일한다.
"""
from __future__ import annotations

WON_PER_MAN = 10_000


def to_man(won: int | float | None) -> int:
    """원 → 만원 (내림). None/0 안전."""
    if not won:
        return 0
    return int(won) // WON_PER_MAN


def to_won(man: int | float | None) -> int:
    """만원 → 원. None/0 안전."""
    if not man:
        return 0
    return int(man) * WON_PER_MAN


def fmt_won(amount: int | float | None, unit: str = "auto") -> str:
    """금액(원)을 '1억2,345만' 형식 문자열로. unit='man' 이면 만원 단위로 강제."""
    amount = int(amount or 0)
    sign = "-" if amount < 0 else ""
    amount = abs(amount)

    if unit == "man":
        return f"{sign}{amount // WON_PER_MAN:,}만"

    if amount >= 100_000_000:
        eok = amount // 100_000_000
        man = (amount % 100_000_000) // 10_000
        return f"{sign}{eok}억{man:,}만" if man else f"{sign}{eok}억"
    return f"{sign}{amount // WON_PER_MAN:,}만"
