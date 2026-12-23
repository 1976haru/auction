"""법원 매각공고 목록 변환과 수집 규칙. 네트워크를 쓰지 않는다."""
import json
from datetime import datetime

import pytest

from modules.auction import court_notice as cn


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    """시험이 실제 법원 사이트에 접속하는 일이 없게 연결 자체를 막는다."""
    def refuse(*a, **k):
        raise AssertionError("시험 중에는 접속할 수 없습니다")
    monkeypatch.setattr("socket.socket.connect", refuse)
    monkeypatch.setattr("socket.create_connection", refuse)

NOW = datetime(2026, 12, 23, 7, 0, tzinfo=cn.KST)


def row(**kw):
    return {
        "docid": "D1", "groupmaemulser": "G1", "boCd": "B000210", "saNo": "20250130000001", "maemulSer": "1",
        "srnSaNo": "2025타경1", "mulBigo": "", "gamevalAmt": "194000000", "minmaePrice": "99328000",
        "notifyMinmaePrice1": "79463000", "yuchalCnt": "5", "maeGiil": "20261224", "maeHh1": "1000",
        "spJogCd": "0004302,0004303", "hjguSido": "서울특별시", "hjguSigu": "성북구", "hjguDong": "정릉동",
        "daepyoLotno": "1-1", "buldNm": "", "buldList": "1층102호", "areaList": "", "lclsUtilCd": "20000",
        "xCordi": "312192", "yCordi": "555694", "pjbBuldList": "철근콘크리트조\r\n67.87㎡", "convAddr": "",
        "jiwonNm": "서울중앙지방법원", "jpDeptNm": "경매2계", "tel": "530-0000", "dspslUsgNm": "아파트", **kw}


class Session:
    def __init__(self, *pages, status=200):
        self.pages, self.status, self.calls = list(pages), status, 0

    def post(self, url, **kw):
        self.calls += 1
        page = self.pages.pop(0)
        return type("R", (), {"status_code": self.status, "json": lambda s: page})()


def page(rows, total, ok=True):
    return {"data": {"ipcheck": ok, "dlt_srchResult": rows, "dma_pageInfo": {"totalCnt": str(total), "groupTotalCount": total}}}


def test_record():
    r = cn.to_record([row()], NOW)
    assert (r["min"], r["appraisal"], r["fail"], r["bld"], r["type"]) == (79463000, 194000000, 5, 67.87, "아파트")
    assert r["end"] == "2026-12-24T10:00" and r["name"] == "정릉동 1-1 1층102호"
    assert [f["code"] for f in r["flags"]] == ["lien", "separate", "failed"]
    # 성북구 정릉동 안에 찍힌다
    assert 37.59 < r["lat"] < 37.63 and 126.99 < r["lng"] < 127.03


def test_no_personal_text():
    r = cn.to_record([row(mulBigo="홍길동 유치권 신고, 임차인 김철수 대항력 있음", areaList="갑구 3번 이영희 지분 전부")], NOW)
    out = json.dumps(r, ensure_ascii=False)
    assert not any(x in out for x in ("홍길동", "김철수", "이영희", "530-0000"))
    assert {"lien", "senior", "share"} <= {f["code"] for f in r["flags"]} and r["share"]


def test_skips_past_and_vehicles():
    assert cn.to_record([row(maeGiil="20261222")], NOW) is None
    assert cn.to_record([row(lclsUtilCd="30000")], NOW) is None


def test_collect_pages_and_groups():
    waits = []
    s = Session(page([row(), row(docid="D2")], 41), page([row(groupmaemulser="G2", maemulSer="2")], 41))
    items, stat = cn.collect({"B000210": "중앙"}, now=NOW, session=s, sleep=waits.append)
    assert len(items) == 2 and stat["requests"] == 2 and len(waits) == 1 and waits[0] >= 4
    assert items[0]["name"].endswith("외 1")


@pytest.mark.parametrize("session", [
    Session(page([], 0, ok=False)), Session({"data": None}), Session({}, status=400), Session({"data": {"ipcheck": True}})])
def test_stops_when_refused(session):
    with pytest.raises(cn.CourtBlocked):
        cn.collect(cn.SEOUL, now=NOW, session=session, sleep=lambda s: None)
    assert session.calls == 1


@pytest.mark.parametrize("usage,name,expected", [
    ("상가,오피스텔,근린시설", "신림오피스텔", "오피스텔"), ("상가,오피스텔,근린시설", "아파트 상가동", "상가"),
    ("연립주택,다세대,빌라", "", "빌라"), ("대지", "", "토지"), ("아파트", "", "아파트")])
def test_type(usage, name, expected):
    assert cn.to_record([row(dspslUsgNm=usage, buldNm=name)], NOW)["type"] == expected


def _rec(**kw):
    return {"name": "역삼동 1", "usage": "아파트", "sido": "서울특별시", "sigungu": "강남구", "appraisal": 100_000_000,
            "min": 80_000_000, "unknowns": [], **kw}


def test_tidy_drops_movables_and_phone():
    assert cn.tidy(_rec(name="신시도길 66 동력선 총톤수 : 7.93톤")) is None
    assert cn.tidy(_rec(usage="자동차,중기")) is None
    assert cn.tidy(_rec(name="남부면 지선 어업의시기 : 1월")) is None
    assert cn.tidy(_rec(name="역삼동 1 2층 공유자 홍길동 지분 2분의 1 전부"))["name"] == "역삼동 1 2층"
    assert cn.tidy(_rec(name="역삼동 1 보관소(02-000-0000)"))["name"] == "역삼동 1 보관소"
    assert cn.tidy(_rec(name="역삼동 100-12 101동 1001호"))["name"] == "역삼동 100-12 101동 1001호"


def test_tidy_sido_names():
    assert cn.tidy(_rec(sido="전라북도"))["sido"] == "전북특별자치도"
    assert cn.tidy(_rec(sido="전남광주통합특별시", sigungu="광산구"))["sido"] == "광주광역시"
    assert cn.tidy(_rec(sido="전남광주통합특별시", sigungu="여수시"))["sido"] == "전라남도"


def test_tidy_notes_price_above_appraisal_once():
    assert cn.tidy(_rec(min=100_001_000))["unknowns"] == []
    odd = cn.tidy(_rec(min=110_000_000))
    assert len(odd["unknowns"]) == 1 and cn.tidy(odd) == odd


def test_changes_between_days():
    now = datetime(2026, 12, 25, 4, 10, tzinfo=cn.KST)
    old = {"a": [100, "2026-12-30T10:00", 0], "b": [100, "2026-12-24T10:00", 0], "c": [100, "2026-12-30T10:00", 0]}
    new = [{"id": "a", "min": 70, "end": "2027-01-30T10:00"}, {"id": "d", "min": 1, "end": "2027-01-02T10:00"}]
    diff = cn.changes(old, new, now)
    assert diff == {"new": ["d"], "price": [["a", 100, 70]], "date": [["a", "2026-12-30T10:00", "2027-01-30T10:00"]],
                    "gone": ["c"], "ended": 1}


def test_drop_rates_need_clear_majority():
    rec = lambda org, fail, price: {"org": org, "fail": fail, "min": price, "appraisal": 1000}  # noqa: E731
    clear = [rec("가 1계", 2, 490)] * 30
    mixed = [rec("나 1계", 1, 700)] * 15 + [rec("나 1계", 1, 800)] * 15
    assert cn.drop_rates(clear + mixed) == {"가": 0.3}


def test_daily_trial_stops_after_block(tmp_path, monkeypatch):
    from scripts import collect_court as cc
    monkeypatch.setattr(cc, "OUT", tmp_path)
    monkeypatch.setattr(cc, "BLOCKED", tmp_path / "BLOCKED")
    calls = []

    def blocked(*a, **k):
        calls.append(1)
        raise cc.cn.CourtBlocked("막힘", ([], {"requests": 1}))
    monkeypatch.setattr(cc.cn, "collect", blocked)
    monkeypatch.setattr(cc.sys, "argv", ["x", "--daily"])
    assert cc.main() == 1 and cc.main() == 1
    assert calls == [1] and not (tmp_path / "all.json").exists()


def test_daily_trial_ends_after_seven_days(tmp_path, monkeypatch):
    from scripts import collect_court as cc
    monkeypatch.setattr(cc, "OUT", tmp_path)
    monkeypatch.setattr(cc, "BLOCKED", tmp_path / "BLOCKED")
    monkeypatch.setattr(cc.cn, "collect", lambda *a, **k: ([], {"requests": 0, "expected": 0}))
    days = [cc.daily(datetime(2026, 12, 24 + n, 4, 10, tzinfo=cn.KST)) for n in range(8)]
    assert days == [0] * 7 + [1]


def test_village_name_kept():
    now = datetime(2026, 12, 20, tzinfo=cn.KST)
    base = {"srnSaNo": "2026타경1", "maeGiil": "20261230", "dspslUsgNm": "전답", "hjguDong": "반남면", "daepyoLotno": "723-1",
            "gamevalAmt": "100", "minmaePrice": "100"}
    assert cn.to_record([{**base, "hjguRd": "신촌리"}], now)["name"] == "반남면 신촌리 723-1"
    assert cn.to_record([{**base, "printSt": "전라남도 나주시 반남면 신촌리 723-1"}], now)["name"] == "반남면 신촌리 723-1"
    assert cn.to_record([base], now)["name"] == "반남면 723-1"


def test_failed_item_without_price_is_not_filled_with_appraisal():
    now = datetime(2026, 12, 20, tzinfo=cn.KST)
    blank = {"notifyMinmaePrice1": "", "minmaePrice": ""}
    assert cn.to_record([row(**blank)], now)["min"] == 0
    assert cn.to_record([row(**blank, yuchalCnt="0")], now)["min"] == 194000000


def test_closed_cases_keep_last_state():
    now = datetime(2026, 12, 24, 4, tzinfo=cn.KST)
    old = {"type": "아파트", "appraisal": 10, "min": 10, "fail": 0, "flags": [{"code": "share"}], "name": "가"}
    before = [{**old, "id": "a", "end": "2026-12-23T10:00"}, {**old, "id": "b", "end": "2026-12-30T10:00"},
              {**old, "id": "c", "end": "2026-12-23T10:00"}, {**old, "id": "d", "end": "2026-12-30T10:00"}]
    new = [{**before[2], "min": 8, "fail": 1, "end": "2027-01-05T10:00"}, before[3]]
    got = cn.closed(before, new, now)
    assert [(c["id"], c["why"]) for c in got] == [("a", "ended"), ("b", "gone"), ("c", "changed")]
    assert got[2]["to"] == [8, "2027-01-05T10:00", 1] and got[0]["flags"] == ["share"] and "name" not in got[0]
