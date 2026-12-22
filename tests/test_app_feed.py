"""온비드·국토부 공식 규격 파싱과 앱 공개 JSON 변환."""
import importlib
import json

import pytest

RAW = {
    "cltrMngNo": "2026-01234-001", "pbctCdtnNo": 77, "onbidCltrNm": "경기도 수원시 영통구 매탄동 1",
    "cltrUsgSclsCtgrNm": "아파트", "cltrUsgMclsCtgrNm": "주거용건물",
    "lctnSdnm": "경기도", "lctnSggnm": "수원시 영통구", "lctnEmdNm": "매탄동",
    "apslEvlAmt": 420000000, "lowstBidPrcIndctCont": "336,000,000", "usbdNft": 2,
    "cltrBidBgngDt": "209912201000", "cltrBidEndDt": "209912221700",
    "landSqms": 31.2, "bldSqms": 59.9, "prptDivCd": "0007", "prptDivNm": "압류재산",
    "alcYn": "N", "ltnoPnu": "4111710100100010000",
}
MORTGAGE = [{"irstDivNm": "근저당권", "rgstYmd": "20200612", "cltrInprNm": "홍길동은행"}]


def _codes(raw, detail):
    from modules.public_sale.app_feed import analyze_risks
    return {f["code"]: f["level"] for f in analyze_risks(raw, detail)[0]}


@pytest.mark.parametrize("wrap", [True, False])
def test_parse_response_shapes(wrap):
    from modules.public_sale.onbid_client import parse_response
    root = {"header": {"resultCode": "00"}, "body": {"items": {"item": RAW}, "totalCount": "1"}}
    items, total = parse_response({"response": root} if wrap else root)
    assert items == [RAW] and total == 1


def test_parse_response_rejects_error_code():
    from modules.public_sale.onbid_client import OnbidApiError, parse_response
    with pytest.raises(OnbidApiError):
        parse_response({"header": {"resultCode": "30", "resultMsg": "SERVICE KEY IS NOT REGISTERED"}})


def test_network_error_never_leaks_key(monkeypatch):
    import requests
    import modules.public_sale.onbid_client as oc
    monkeypatch.setattr(oc, "PUBLIC_DATA_KEY", "SECRET%2BKEY")

    def boom(url, params, timeout):
        assert params["serviceKey"] == "SECRET+KEY"  # Encoding 키도 이중 인코딩되지 않음
        raise requests.ConnectionError(f"{url}?serviceKey={params['serviceKey']}")
    monkeypatch.setattr(oc.requests, "get", boom)
    with pytest.raises(oc.OnbidApiError) as e:
        oc.fetch_list_page()
    assert "SECRET" not in str(e.value)


def test_hidden_price_is_not_a_number():
    from modules.public_sale.onbid_client import parse_won
    assert parse_won("비공개") == 0
    assert parse_won("336,000,000 원") == 336000000


def test_db_item_uses_manwon():
    from modules.public_sale.onbid_client import to_db_item
    it = to_db_item(RAW)
    assert (it["appraisal_price"], it["min_bid_price"]) == (42000, 33600)
    assert it["bid_date"] == "2099-12-20~2099-12-22"


def test_senior_tenant_vs_junior_tenant():
    def d(ymd):
        return {"rgstPrmrInfList": MORTGAGE, "leasInfList": [{"mvinYmd": ymd, "bidGrteeAmt": 1}]}
    assert _codes(RAW, d("20181105"))["tenant_senior"] == "high"
    assert _codes(RAW, d("20220318")) == {"tenant": "medium"}
    # 같은 날이면 대항력은 다음 날 0시부터라 선순위로 보지 않는다
    assert "tenant_senior" not in _codes(RAW, d("20200612"))


def test_empty_phrases_are_not_risks():
    detail = {"rgstPrmrInfList": MORTGAGE, "dsplVldCont": "해당사항 없음",
              "papsInf": [{"sttyEbrVldCont": "해당 없음", "ersrExclRgtCont": "-"}]}
    assert _codes(RAW, detail) == {}


def test_missing_detail_and_non_seized_stay_unknown():
    from modules.public_sale.app_feed import analyze_risks
    assert analyze_risks(RAW, None)[1]
    assert any("등기부" in u for u in analyze_risks({**RAW, "prptDivCd": "0010"}, {})[1])


def test_personal_names_never_exported():
    from modules.public_sale.app_feed import build_record
    detail = {
        "rgstPrmrInfList": MORTGAGE,
        "leasInfList": [{"cltrInprNm": "김아무개", "mvinYmd": "20181105", "bidGrteeAmt": 1}],
        "ocpyRelList": [{"acpmPrptOcpyIrpsFlnm": "박아무개", "mvinYmd": "20190101"}],
        "dtbtRqrMtrsList": [{"acpmPrptBondDclFlnm": "이아무개"}],
        "pytnMtrsCont": "점유자 최아무개가 유치권 주장",
    }
    rec = build_record(RAW, detail)
    out = json.dumps(rec, ensure_ascii=False)
    assert "아무개" not in out and "홍길동" not in out
    assert "lien" in {f["code"] for f in rec["flags"]}


def test_share_item_has_no_market_price():
    from modules.public_sale.app_feed import build_record
    assert build_record({**RAW, "alcYn": "Y"}, {}, {"median": 1})["market"] is None


XML = """<response><header><resultCode>000</resultCode></header><body><items>
<item><aptNm>가</aptNm><excluUseAr>59.9</excluUseAr><dealAmount> 41,000</dealAmount><dealYear>2026</dealYear><dealMonth>11</dealMonth><dealDay>3</dealDay><umdNm>매탄동</umdNm></item>
<item><aptNm>가</aptNm><excluUseAr>60.1</excluUseAr><dealAmount>43,000</dealAmount><dealYear>2026</dealYear><dealMonth>11</dealMonth><dealDay>9</dealDay><umdNm>매탄동</umdNm></item>
<item><aptNm>나</aptNm><excluUseAr>58.0</excluUseAr><dealAmount>42,000</dealAmount><dealYear>2026</dealYear><dealMonth>10</dealMonth><dealDay>1</dealDay><umdNm>매탄동</umdNm></item>
<item><aptNm>가</aptNm><excluUseAr>59.9</excluUseAr><dealAmount>99,000</dealAmount><dealYear>2026</dealYear><dealMonth>11</dealMonth><dealDay>5</dealDay><umdNm>매탄동</umdNm><cdealType>O</cdealType></item>
</items></body></response>"""


def test_molit_parses_english_tags_and_drops_cancelled():
    from modules.price.molit_api import parse_trades, summarize_similar
    trades = parse_trades(XML, "aptNm")
    assert [t["trade_price"] for t in trades] == [41000, 43000, 42000]
    assert summarize_similar(trades, dong="매탄동", area_m2=59.9)["median"] == 42000
    assert summarize_similar(trades, dong="매탄동", area_m2=84.9) is None
    assert summarize_similar(trades, dong="원천동", area_m2=59.9) is None


def test_recent_months_crosses_year():
    from datetime import date
    from modules.price.molit_api import recent_months
    assert recent_months(3, date(2026, 1, 31)) == ["202601", "202512", "202511"]


def test_mock_fallback_is_not_labelled_real(monkeypatch):
    """실거래 0건 → mock 폴백인데 출처를 real 로 적던 문제."""
    import modules.valuation.price_matcher as pm
    monkeypatch.setattr(pm, "USE_MOCK_APIS", False)
    monkeypatch.setattr(pm, "PUBLIC_DATA_KEY", "k")
    import modules.valuation.real_molit_api as rm
    monkeypatch.setattr(rm, "fetch_trades", lambda *a, **k: [])
    out = pm.match_price({"address_full": "서울특별시 강남구 역삼동 1", "item_type": "아파트",
                          "area_m2": 60, "appraisal_price": 50000, "min_bid_price": 40000})
    assert "synthetic" in json.dumps(out, ensure_ascii=False, default=str)


def test_export_without_key_keeps_existing_file(monkeypatch, tmp_path):
    import scripts.export_app_data as ex
    importlib.reload(ex)
    out = tmp_path / "listings.json"
    out.write_text("keep", encoding="utf-8")
    monkeypatch.setattr(ex, "OUT", out)
    monkeypatch.setattr(ex.config, "PUBLIC_DATA_KEY", "")
    monkeypatch.setattr("sys.argv", ["export_app_data.py"])
    assert ex.main() == 1
    assert out.read_text(encoding="utf-8") == "keep"


def test_sample_payload_is_marked():
    from scripts.app_sample import sample_payload
    p = sample_payload()
    assert p["mode"] == "sample" and len(p["items"]) >= 15
    assert all("예시" in i["name"] for i in p["items"])


def test_high_risk_comes_first():
    from modules.public_sale.app_feed import build_record
    raw = {**RAW, "evcRsbyTrgtCont": "매수인", "usbdNft": 4}
    rec = build_record(raw, {"rgstPrmrInfList": MORTGAGE, "leasInfList": [{"mvinYmd": "20181105"}]})
    assert rec["flags"][0]["code"] == "tenant_senior"


def test_write_also_makes_small_meta_for_home_page(tmp_path):
    from scripts import export_app_data
    out = tmp_path / "listings.json"
    export_app_data.write({"mode": "sample", "generatedAt": "2026-12-22T20:00+09:00", "items": [{"id": "a"}, {"id": "b"}]}, out)
    meta = json.loads((tmp_path / "meta.json").read_text(encoding="utf-8"))
    assert meta == {"mode": "sample", "generatedAt": "2026-12-22T20:00+09:00", "count": 2}
    assert out.exists() and not list(tmp_path.glob("*.tmp"))
