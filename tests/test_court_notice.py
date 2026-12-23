"""법원 매각공고 목록 변환과 수집 규칙. 네트워크를 쓰지 않는다."""
import json
from datetime import datetime

import pytest

from modules.auction import court_notice as cn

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
