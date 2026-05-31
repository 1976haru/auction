"""
core/provenance.py
데이터 출처(real / synthetic) 추적 — "조용한 mock 폴백" 차단.

실데이터 모드에서 외부 API 키가 없어 각 보강 단계(시세/입지/권리/문서)가 mock 으로
폴백할 때, 그 사실을 물건 단위로 기록해 합성 데이터를 실데이터로 오인하지 않게 한다.

- items.data_source_map : {"items":"real","price":"synthetic","location":"synthetic",...}
- items.is_synthetic    : 한 레이어라도 synthetic 이면 1
- metrics(name='mock_fallback') : **실데이터 모드(USE_MOCK_APIS=false)** 에서 폴백 시에만 적재
  (순수 mock/데모 모드는 설계상 합성이므로 폴백 경보를 울리지 않는다)

배지/경고/strict 추천 제외는 이 모듈의 기록을 단일 출처로 사용한다.
"""
from __future__ import annotations

import json
import os

from core.database import get_connection, init_db
from core.logger import log

LAYERS = ("items", "price", "location", "rights", "documents")
REAL = "real"
SYNTHETIC = "synthetic"


def strict_enabled() -> bool:
    """REAL_MODE_STRICT=true 면 합성 물건을 추천에서 제외한다."""
    return str(os.getenv("REAL_MODE_STRICT", "false")).strip().lower() in (
        "1", "true", "yes", "on")


def _load_map(raw) -> dict:
    if not raw:
        return {}
    try:
        v = json.loads(raw)
        return v if isinstance(v, dict) else {}
    except Exception:
        return {}


def _emit_fallback(item_id: int, layer: str) -> None:
    """실데이터 모드일 때만 mock_fallback 메트릭 적재."""
    try:
        from core import config
        if config.USE_MOCK_APIS:
            return  # 순수 mock 모드는 폴백이 아니라 설계상 합성
        from core.observability import record_metric
        record_metric("mock_fallback", 1.0, {"layer": layer, "item_id": item_id})
    except Exception as e:  # noqa: BLE001
        log.warning(f"[provenance] mock_fallback 메트릭 실패: {e}")


def mark(item_id: int | None, layer: str, source: str,
         conn=None, emit_metric: bool = True) -> None:
    """물건 한 건의 한 레이어 출처를 기록. source: 'real' | 'synthetic'."""
    if not item_id:
        return
    own = conn is None
    if own:
        init_db()
        conn = get_connection()
    row = conn.execute("SELECT data_source_map FROM items WHERE id=?", (item_id,)).fetchone()
    if row is None:
        if own:
            conn.close()
        return
    m = _load_map(row["data_source_map"])
    m[layer] = source
    is_syn = 1 if any(v == SYNTHETIC for v in m.values()) else 0
    conn.execute(
        "UPDATE items SET data_source_map=?, is_synthetic=? WHERE id=?",
        (json.dumps(m, ensure_ascii=False), is_syn, item_id),
    )
    if own:
        conn.commit()
        conn.close()
    if emit_metric and source == SYNTHETIC:
        _emit_fallback(item_id, layer)


def bulk_mark(item_ids, layer: str, source: str) -> None:
    """여러 물건의 동일 레이어 출처를 한 트랜잭션으로 기록."""
    ids = [i for i in (item_ids or []) if i]
    if not ids:
        return
    init_db()
    conn = get_connection()
    for iid in ids:
        mark(iid, layer, source, conn=conn, emit_metric=False)
    conn.commit()
    conn.close()
    # 트랜잭션 종료 후 메트릭 적재(락 회피)
    if source == SYNTHETIC:
        for iid in ids:
            _emit_fallback(iid, layer)


def get(item_id: int) -> dict:
    """{'map': {...}, 'is_synthetic': bool} 반환."""
    conn = get_connection()
    row = conn.execute(
        "SELECT data_source_map, is_synthetic FROM items WHERE id=?", (item_id,)
    ).fetchone()
    conn.close()
    if row is None:
        return {"map": {}, "is_synthetic": False}
    return {"map": _load_map(row["data_source_map"]),
            "is_synthetic": bool(row["is_synthetic"])}


def badge(item_id: int) -> str:
    """카드/탭 표시용 짧은 배지 문자열."""
    return "🧪 데모 데이터" if get(item_id)["is_synthetic"] else "✅ 실데이터"


def layer_label(item_id: int, layer: str, real_detail: str = "") -> str:
    """상세 탭 상단 출처 라벨. 예: '시세분석 [🧪 합성]' / '시세분석 [✅ 실거래 12건]'."""
    src = get(item_id)["map"].get(layer)
    if src == REAL:
        return f"[✅ {real_detail or '실데이터'}]"
    return "[🧪 합성]"


def summarize(item_ids=None) -> dict:
    """출처 집계. Returns total / fully_real / partial_synthetic / recommendable_strict / by_layer."""
    conn = get_connection()
    if item_ids:
        qs = ",".join("?" * len(item_ids))
        rows = conn.execute(
            f"SELECT data_source_map, is_synthetic FROM items WHERE id IN ({qs})",
            list(item_ids),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT data_source_map, is_synthetic FROM items "
            "WHERE status='active' OR status IS NULL"
        ).fetchall()
    conn.close()

    total = len(rows)
    fully_real = 0
    partial = 0
    by_layer: dict[str, int] = {}
    for r in rows:
        m = _load_map(r["data_source_map"])
        syn_layers = [k for k, v in m.items() if v == SYNTHETIC]
        if r["is_synthetic"] or syn_layers:
            partial += 1
        else:
            fully_real += 1
        for k in syn_layers:
            by_layer[k] = by_layer.get(k, 0) + 1
    return {
        "total": total,
        "fully_real": fully_real,
        "partial_synthetic": partial,
        "recommendable_strict": fully_real,
        "by_layer": by_layer,
    }
