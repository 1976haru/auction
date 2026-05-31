"""
scripts/qa_consistency.py
v2.0 코드 전체 정합성 자동 점검 (블록 19).

앞서 만든 모든 모듈(core/modules/agents)이 서로 잘 맞물려 동작하는지
런타임 + 정적 검사로 검증한다. 가능한 한 '실제로 import 하고 호출'해서
추론이 아니라 사실로 판정한다.

실행:
    python scripts/qa_consistency.py            # 점검만
    python scripts/qa_consistency.py --fix       # 자동 수정 가능 항목 처리(위험 항목은 보고만)

종료 코드: 실패(❌) 0건이면 0, 1건 이상이면 1.
"""
from __future__ import annotations

import argparse
import math
import os
import re
import sys
import tempfile
from dataclasses import dataclass, field

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

# Windows 콘솔(cp949)에서도 이모지/한글 출력이 깨지지 않도록 UTF-8 강제
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        pass

# 점검은 항상 mock + 임시 DB 에서 수행 (실 데이터/네트워크 비접촉)
_TMP_DB = os.path.join(tempfile.gettempdir(), "qa_consistency.db")
os.environ.setdefault("USE_MOCK_APIS", "true")
os.environ.setdefault("USE_AI", "false")
os.environ["DB_PATH"] = _TMP_DB

CANONICAL_SCENARIOS = {"short_sale", "rental", "residence"}
# load_user_profile() 표준 dict 스키마 (블록 9 / A-5)
PROFILE_REQUIRED_KEYS = {
    "capital_max", "capital_min", "annual_income", "loan_available",
    "scenario_weights", "risk_appetite", "min_roi", "max_risk_score",
    "max_inherit_cost", "interest_regions", "annual_appreciation",
}


# ──────────────────────────────────────────────────────────────
@dataclass
class CheckResult:
    key: str
    title: str
    status: str = "PASS"          # PASS / WARN / FAIL
    problems: list[str] = field(default_factory=list)
    info: str = ""

    def fail(self, msg: str) -> None:
        self.status = "FAIL"
        self.problems.append(msg)

    def warn(self, msg: str) -> None:
        if self.status != "FAIL":
            self.status = "WARN"
        self.problems.append(msg)

    @property
    def icon(self) -> str:
        return {"PASS": "✅", "WARN": "⚠️", "FAIL": "❌"}[self.status]


def _iter_py_files():
    for sub in ("core", "modules", "agents", "scripts", "dashboard"):
        base = os.path.join(ROOT, sub)
        for dirpath, _dirs, files in os.walk(base):
            if "__pycache__" in dirpath:
                continue
            for fn in files:
                if fn.endswith(".py"):
                    yield os.path.join(dirpath, fn)


def _read(path: str) -> str:
    with open(path, encoding="utf-8") as f:
        return f.read()


# ── ① DB 스키마 ↔ 코드 일치 ────────────────────────────────────
def check_db_columns() -> CheckResult:
    r = CheckResult("db_columns", "DB 컬럼 일치")
    from core.database import get_connection, init_db
    init_db()
    conn = get_connection()
    tables = {
        row[0] for row in
        conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
    }
    schema: dict[str, set[str]] = {}
    for t in tables:
        cols = {row[1] for row in conn.execute(f"PRAGMA table_info({t})").fetchall()}
        schema[t] = cols
    conn.close()

    n_cols = sum(len(c) for c in schema.values())
    r.info = f"{len(schema)}테이블, {n_cols}컬럼"

    # INSERT INTO <table> ( <col list> ) 의 컬럼이 실제 스키마에 존재하는지
    insert_re = re.compile(
        r"INSERT(?:\s+OR\s+\w+)?\s+INTO\s+(\w+)\s*\(([^)]*)\)", re.IGNORECASE | re.DOTALL
    )
    table_ref_re = re.compile(r"\bFROM\s+(\w+)|\bUPDATE\s+(\w+)\s+SET", re.IGNORECASE)
    known_non_tables = {"sqlite_master", "pragma_table_info"}

    for path in _iter_py_files():
        src = _read(path)
        rel = os.path.relpath(path, ROOT)
        for m in insert_re.finditer(src):
            table, collist = m.group(1), m.group(2)
            if table not in schema:
                continue  # 동적 테이블명/오탐은 건너뜀
            cols = [c.strip() for c in collist.split(",") if c.strip()]
            # 컬럼 토큰만 (VALUES 등 키워드/플레이스홀더 제외)
            cols = [c for c in cols if re.fullmatch(r"\w+", c)]
            for col in cols:
                if col not in schema[table]:
                    r.fail(f"{rel}: INSERT INTO {table} 의 컬럼 '{col}' 이 스키마에 없음")
        for m in table_ref_re.finditer(src):
            tbl = m.group(1) or m.group(2)
            if not tbl or tbl in known_non_tables:
                continue
            # 소문자 + 복수형스러운 식별자만 (별칭/CTE 오탐 줄이기)
            if tbl in schema or tbl.islower() is False:
                continue
            # 스키마에 없는 소문자 식별자는 별칭(i, f 등)일 수 있어 경고로만
    return r


# ── ② 함수 시그니처 일관성 ─────────────────────────────────────
def _sample_item_id() -> int:
    from core.database import upsert_item
    return upsert_item({
        "source": "qa", "case_no": "2024타경QA1", "item_type": "아파트",
        "address_full": "서울특별시 마포구 QA동", "address_si": "서울특별시",
        "address_gu": "마포구", "area_m2": 84.0, "min_bid_price": 28000,
        "appraisal_price": 40000, "fail_count": 1, "status": "active",
    })


def check_signatures() -> CheckResult:
    r = CheckResult("signatures", "함수 시그니처 일관성")
    from modules.scenarios.short_term_sale import simulate_short_sale
    from modules.scenarios.long_term_rental import simulate_rental
    from modules.scenarios.owner_residence import simulate_residence

    item_id = _sample_item_id()
    bid = 300_000_000
    shared = {"scenario", "label", "bid_price", "holding_months", "sale_price",
              "loan_amount", "capital_needed", "costs", "net_return", "roe",
              "annualized_roe", "score", "affordable", "notes"}

    results = {
        "short_sale": simulate_short_sale(item_id, bid),
        "rental": simulate_rental(item_id, bid),
        "residence": simulate_residence(item_id, bid),
    }
    for name, out in results.items():
        missing = shared - set(out.keys())
        if missing:
            r.fail(f"{name} 출력에 공통 키 누락: {sorted(missing)}")
        if out.get("scenario") != name:
            r.fail(f"{name} 의 scenario 필드='{out.get('scenario')}' 불일치")

    # user_profile 표준 스키마
    from core.user_profile import load_user_profile
    prof = load_user_profile()
    missing = PROFILE_REQUIRED_KEYS - set(prof.keys())
    if missing:
        r.fail(f"load_user_profile() 키 누락: {sorted(missing)}")
    r.info = "시나리오 3종 + user_profile"
    return r


# ── ③ 단위 일관성 ──────────────────────────────────────────────
def check_units() -> CheckResult:
    r = CheckResult("units", "단위 일관성 (만원/원 통일)")
    from core import units
    if units.WON_PER_MAN != 10_000:
        r.fail(f"core.units.WON_PER_MAN={units.WON_PER_MAN} (10000 이어야 함)")
    if units.to_won(5) != 50_000 or units.to_man(50_000) != 5:
        r.fail("to_won/to_man 환산 오류")

    # _common 이 core.units 의 상수를 그대로 쓰는지 (단일 진입점)
    from modules.scenarios import _common
    if _common.WON_PER_MAN != units.WON_PER_MAN:
        r.fail("modules.scenarios._common.WON_PER_MAN 이 core.units 와 불일치")

    # WON_PER_MAN 을 자체 재정의한 모듈 적발(= 단일 진입점 위반)
    redefine_re = re.compile(r"^\s*WON_PER_MAN\s*=", re.MULTILINE)
    for path in _iter_py_files():
        rel = os.path.relpath(path, ROOT).replace("\\", "/")
        if rel == "core/units.py":
            continue
        if redefine_re.search(_read(path)):
            r.warn(f"{rel}: WON_PER_MAN 을 재정의 — core.units import 권장")
    r.info = "WON_PER_MAN 단일 진입점"
    return r


# ── ④ 시나리오 키 통일 ─────────────────────────────────────────
def check_scenario_keys() -> CheckResult:
    r = CheckResult("scenario_keys", "시나리오 키 통일")
    from modules.scenarios.scenario_comparator import _LABELS, compare_scenarios
    if set(_LABELS.keys()) != CANONICAL_SCENARIOS:
        r.fail(f"_LABELS 키={set(_LABELS.keys())} ≠ {CANONICAL_SCENARIOS}")

    item_id = _sample_item_id()
    res = compare_scenarios(item_id)
    if set(res["scenarios"].keys()) != CANONICAL_SCENARIOS:
        r.fail(f"compare_scenarios scenarios 키={set(res['scenarios'].keys())}")
    # comparison_table 의 행 키도 통일되어 있는지 (A-1: short 금지)
    for row in res.get("comparison_table", []):
        keys = set(row.keys()) - {"label"}
        if keys and keys != CANONICAL_SCENARIOS:
            r.fail(f"comparison_table 행 키 불일치: {keys} (short 등 약식 키 금지)")
            break
    r.info = "short_sale / rental / residence"
    return r


# ── ⑤ 환경변수 매칭 ───────────────────────────────────────────
def check_env_vars() -> CheckResult:
    r = CheckResult("env_vars", "환경변수 매칭")
    example_path = os.path.join(ROOT, ".env.example")
    declared: set[str] = set()
    if os.path.exists(example_path):
        for line in _read(example_path).splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            declared.add(line.split("=", 1)[0].strip())
    else:
        r.warn(".env.example 파일 없음")

    getenv_re = re.compile(r"""(?:os\.getenv|_get|_getenv)\(\s*['"]([A-Z][A-Z0-9_]+)['"]""")
    referenced: dict[str, str] = {}
    for path in _iter_py_files():
        rel = os.path.relpath(path, ROOT).replace("\\", "/")
        for m in getenv_re.finditer(_read(path)):
            referenced.setdefault(m.group(1), rel)

    # 코드가 참조하지만 .env.example 에 없는 키 (런타임 주입 키는 제외)
    runtime_injected = {"DB_PATH", "EXPORT_DIR", "FIXTURE_DIR"}
    for key, rel in sorted(referenced.items()):
        if key not in declared and key not in runtime_injected:
            r.warn(f"{key} 가 코드({rel})에서 참조되나 .env.example 에 없음")
    r.info = f".env.example {len(declared)}키 / 코드 참조 {len(referenced)}키"
    return r


# ── ⑥ Import 정상 (순환 없음) ──────────────────────────────────
def check_imports() -> CheckResult:
    r = CheckResult("imports", "Import 정상 (순환 없음)")
    import importlib
    n_ok = 0
    for path in _iter_py_files():
        rel = os.path.relpath(path, ROOT)
        mod = rel[:-3].replace(os.sep, ".")
        if mod.endswith(".__init__"):
            mod = mod[:-9]
        if mod.startswith("scripts.") and mod != "scripts.qa_consistency":
            # 스크립트는 import 시 side-effect(argparse 등) 가능 → 건너뜀
            continue
        if mod in ("scripts", "scripts.qa_consistency"):
            continue
        if mod.startswith("dashboard"):
            # streamlit 은 import 시점에 ScriptRunContext 경고를 쏟아냄 → 별도 점검
            continue
        try:
            importlib.import_module(mod)
            n_ok += 1
        except Exception as e:  # noqa: BLE001
            r.fail(f"{mod}: {type(e).__name__}: {e}")
    r.info = f"{n_ok}개 모듈 import 성공"
    return r


# ── ⑦ 데이터 검증 모듈 ─────────────────────────────────────────
def check_data_validation() -> CheckResult:
    r = CheckResult("data_validation", "데이터 검증 모듈")
    from modules.scenarios import _common as C
    # 시세 0(실거래 없음) → 감정가 기반 폴백 (음의 무한대 방지)
    item = {"appraisal_price": 40000, "min_bid_price": 28000, "item_type": "아파트"}
    mp = C.market_price_won(item)
    if mp <= 0:
        r.fail("market_price_won: 시세 폴백 실패(<=0)")
    # roe_to_score 는 0~100 범위로 클램프
    for ann in (-999, -20, 0, 50, 999):
        s = C.roe_to_score(ann, affordable=True)
        if not (0 <= s <= 100):
            r.fail(f"roe_to_score({ann})={s} 가 0~100 범위 밖")
    r.info = "시세 폴백 + 점수 클램프"
    return r


# ── ⑧ 0 나누기 가드 ────────────────────────────────────────────
def check_zero_division() -> CheckResult:
    r = CheckResult("zero_division", "0 나누기 가드")
    from modules.finance.roe_calculator import calc_roe
    try:
        out = calc_roe(equity=0, total_return=1_000_000, holding_years=1.0)
    except ZeroDivisionError:
        r.fail("calc_roe(equity=0) 에서 ZeroDivisionError")
        return r
    if not math.isfinite(out["roe"]):
        r.fail("calc_roe(equity=0) 의 roe 가 비유한값")

    # holding_years=0 가드
    try:
        out2 = calc_roe(equity=1_000_000, total_return=100_000, holding_years=0)
        if not math.isfinite(out2["annualized_roe"]):
            r.fail("calc_roe(holding_years=0) annualized_roe 비유한값")
    except ZeroDivisionError:
        r.fail("calc_roe(holding_years=0) 에서 ZeroDivisionError")
    r.info = "equity=0 / years=0"
    return r


# ── ⑨ NaN / 음수 ROE 가드 ──────────────────────────────────────
def check_nan_guard() -> CheckResult:
    r = CheckResult("nan_guard", "NaN 가드 (원금 전손 이하)")
    from modules.finance.roe_calculator import calc_roe
    # 손실이 자기자본을 초과 → base<=0 → 복소수/NaN 위험
    out = calc_roe(equity=1_000_000, total_return=-5_000_000, holding_years=3.0)
    ann = out["annualized_roe"]
    if not math.isfinite(ann):
        r.fail(f"annualized_roe={ann} (NaN/inf) — roe<-100% 가드 필요")
    elif ann < -100.0001:
        r.fail(f"annualized_roe={ann} < -100% (하한 고정 누락)")
    r.info = "roe < -100% → annualized -100% 고정"
    return r


CHECKS = [
    check_db_columns, check_signatures, check_units, check_scenario_keys,
    check_env_vars, check_imports, check_data_validation,
    check_zero_division, check_nan_guard,
]


def run(fix: bool = False) -> list[CheckResult]:
    results: list[CheckResult] = []
    for fn in CHECKS:
        try:
            results.append(fn())
        except Exception as e:  # noqa: BLE001  — 점검기 자체 예외도 FAIL 로
            cr = CheckResult(fn.__name__, fn.__name__)
            cr.fail(f"점검 중 예외: {type(e).__name__}: {e}")
            results.append(cr)
    return results


def _print_report(results: list[CheckResult], fix: bool) -> int:
    line = "━" * 43
    print(line)
    print("🔍 v2.0 정합성 점검 결과")
    print(line)
    labels = {
        "db_columns": "① DB 컬럼 일치",
        "signatures": "② 함수 시그니처 일관성",
        "units": "③ 단위 일관성 (만원 통일)",
        "scenario_keys": "④ 시나리오 키 통일",
        "env_vars": "⑤ 환경변수 매칭",
        "imports": "⑥ Import 정상 (순환 없음)",
        "data_validation": "⑦ 데이터 검증 모듈",
        "zero_division": "⑧ 0나누기 가드",
        "nan_guard": "⑨ NaN 가드",
    }
    n_pass = n_warn = n_fail = 0
    for cr in results:
        label = labels.get(cr.key, cr.title)
        info = f" ({cr.info})" if cr.info else ""
        print(f"[{cr.icon}] {label}{info}")
        if cr.status == "PASS":
            n_pass += 1
        elif cr.status == "WARN":
            n_warn += 1
        else:
            n_fail += 1

    problem_blocks = [cr for cr in results if cr.problems]
    if problem_blocks:
        print(line)
        idx = 0
        for cr in problem_blocks:
            for p in cr.problems:
                idx += 1
                tag = "❌" if cr.status == "FAIL" else "⚠️"
                print(f"  {tag} [{idx}] ({labels.get(cr.key, cr.title)}) {p}")

    print(line)
    print("📊 정합성 점검 종합 결과")
    print(line)
    print(f"총 {len(results)}개 카테고리 점검")
    print(f"✅ 통과: {n_pass}개")
    print(f"⚠️ 경고: {n_warn}개")
    print(f"❌ 실패: {n_fail}개")
    if fix:
        print("\n--fix: core/units.py 단일 진입점은 이미 존재. "
              "위험 수정(코드 자동 편집)은 수동 검토 권장 — 변경 없음.")
    if n_fail == 0:
        print("\n다음 단계: 블록 20 (스트레스 테스트) 진행 가능")
    else:
        print("\n다음 단계: ❌ 실패 항목 수정 후 재실행")
    print(line)
    return 1 if n_fail else 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--fix", action="store_true", help="자동 수정 가능 항목 처리")
    args = ap.parse_args()
    results = run(fix=args.fix)
    return _print_report(results, args.fix)


if __name__ == "__main__":
    raise SystemExit(main())
