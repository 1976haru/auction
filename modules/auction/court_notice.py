"""
modules/auction/court_notice.py
법원경매정보(courtauction.go.kr) 부동산 매각공고 목록 → 앱 레코드.

원칙
- 누구나 로그인 없이 보는 검색 목록만 읽는다. 물건 상세, 사진, 문서는 받지 않는다.
- 한 번에 한 요청, 사이를 WAIT 초 띄운다. 거절되면 재시도나 우회 없이 바로 멈춘다.
- 정해 둔 항목만 옮긴다. 전화번호는 버리고, 이름이 섞일 수 있는 비고와 목록 내역은
  단어만 확인하고 원문을 남기지 않는다.
- 매각기일이 지난 물건은 담지 않는다.
"""
from __future__ import annotations

import math
import random
import re
import time
from datetime import datetime, timedelta, timezone

import requests

from modules.public_sale.app_feed import HOUSING, _flag
from modules.public_sale.onbid_client import normalize_type

URL = "https://www.courtauction.go.kr/pgj/pgjsearch/searchControllerMain.on"
USER_AGENT = "auction-agent/0.1 (low-rate notice reader)"
KST = timezone(timedelta(hours=9))
PAGE_SIZE = 40          # 사이트 화면에서 고를 수 있는 가장 큰 값
WAIT = (4.0, 6.0)
MAX_REQUESTS = 80
SEOUL = {
    "B000210": "서울중앙지방법원", "B000211": "서울동부지방법원", "B000215": "서울서부지방법원",
    "B000212": "서울남부지방법원", "B000213": "서울북부지방법원",
}

# 서울을 뺀 나머지 법원 (사이트의 법원 선택 목록)
OTHERS = dict(pair.split(":") for pair in (
    "B000214:의정부지방법원 B214807:고양지원 B214804:남양주지원 B000240:인천지방법원 B000241:부천지원 "
    "B000250:수원지방법원 B000251:성남지원 B000252:여주지원 B000253:평택지원 B250826:안산지원 B000254:안양지원 "
    "B000260:춘천지방법원 B000261:강릉지원 B000262:원주지원 B000263:속초지원 B000264:영월지원 "
    "B000270:청주지방법원 B000271:충주지원 B000272:제천지원 B000273:영동지원 "
    "B000280:대전지방법원 B000281:홍성지원 B000282:논산지원 B000283:천안지원 B000284:공주지원 B000285:서산지원 "
    "B000310:대구지방법원 B000311:안동지원 B000312:경주지원 B000313:김천지원 B000314:상주지원 B000315:의성지원 "
    "B000316:영덕지원 B000317:포항지원 B000320:대구서부지원 "
    "B000410:부산지방법원 B000412:부산동부지원 B000414:부산서부지원 B000411:울산지방법원 "
    "B000420:창원지방법원 B000431:마산지원 B000421:진주지원 B000422:통영지원 B000423:밀양지원 B000424:거창지원 "
    "B000510:광주지방법원 B000511:목포지원 B000512:장흥지원 B000513:순천지원 B000514:해남지원 "
    "B000520:전주지방법원 B000521:군산지원 B000522:정읍지원 B000523:남원지원 B000530:제주지방법원").split())


class CourtBlocked(RuntimeError):
    """사이트가 거절했다. 다시 시도하지 말고 사람이 확인해야 한다."""

    def __init__(self, msg: str, partial: tuple[list[dict], dict] | None = None):
        super().__init__(msg)
        self.partial = partial or ([], {})


# 검색 화면의 '매각특수조건' 값과 이름
_CONDITIONS = {
    "0004301": ("superficies", "high", "법정지상권 관련 표시", "토지를 사도 그 위 건물을 철거하지 못하거나 사용이 제한될 수 있습니다."),
    "0004302": ("separate", "medium", "별도등기 있음", "토지에 건물과 다른 등기가 따로 있습니다. 낙찰 뒤 남는 권리인지 토지 등기부도 확인하세요."),
    "0004303": ("lien", "high", "유치권 관련 표시", "공사대금 등을 받을 때까지 점유를 주장할 수 있는 권리입니다. 낙찰자가 부담할 수 있어 성립 여부 확인이 필요합니다."),
    "0004304": ("grave", "high", "분묘기지권 관련 표시", "묘지가 있으면 토지 사용이 제한되고 이장이 어려울 수 있습니다."),
    "0004305": ("resale", "medium", "재매각 물건", "앞선 낙찰자가 잔금을 내지 않았습니다. 이유를 확인하고, 입찰보증금 비율이 더 높은지 공고를 보세요."),
    "0004306": ("special", "medium", "특별매각조건 있음", "보증금 비율이나 자격 같은 조건이 따로 붙어 있습니다. 공고 원문을 확인하세요."),
    "0004307": ("farm", "medium", "농지취득자격증명 필요", "정해진 기한 안에 증명을 내지 못하면 매각이 허가되지 않고 보증금을 잃을 수 있습니다."),
    "0004308": ("notice", "high", "예고등기 표시", "소유권을 다투는 소송이 있을 수 있습니다. 소송 결과에 따라 소유권을 잃을 수 있습니다."),
    "0004309": ("senior", "high", "선순위 권리 표시", "낙찰 뒤에도 남는 권리나 보증금이 있을 수 있습니다. 매각물건명세서를 꼭 확인하세요."),
    "0004310": ("preempt", "medium", "우선매수신고 있음", "공유자나 임차인이 같은 가격으로 먼저 살 수 있어 최고가를 써도 낙찰받지 못할 수 있습니다."),
}
_WORDS = (
    (re.compile(r"지분"), ("share", "high", "지분 매각 가능성", "부동산 전체가 아니라 일부 지분만 파는 물건일 수 있습니다. 단독 사용과 처분, 대출이 어렵습니다.")),
    (re.compile(r"유치권"), _CONDITIONS["0004303"]),
    (re.compile(r"법정지상권"), _CONDITIONS["0004301"]),
    (re.compile(r"분묘"), _CONDITIONS["0004304"]),
    (re.compile(r"대항력|보증금\S* *인수|인수될 수"), _CONDITIONS["0004309"]),
    (re.compile(r"위반건축물"), ("illegal", "medium", "위반건축물 문구", "이행강제금과 원상복구 의무를 이어받을 수 있고 대출이 제한될 수 있습니다.")),
    (re.compile(r"농지취득"), _CONDITIONS["0004307"]),
)
_SQM = re.compile(r"(\d[\d,]*(?:\.\d+)?) *(?:㎡|제곱미터)")


def _body(court: str, page: int, start: str, end: str) -> dict:
    """검색 화면이 보내는 것과 같은 모양의 요청."""
    blank = ("rletDspslSpcCondCd rprsAdongSdCd rprsAdongSggCd rprsAdongEmdCd rdnmSdCd rdnmSggCd rdnmNo "
             "mvprpDspslPlcAdongSdCd mvprpDspslPlcAdongSggCd mvprpDspslPlcAdongEmdCd rdDspslPlcAdongSdCd "
             "rdDspslPlcAdongSggCd rdDspslPlcAdongEmdCd jdbnCd execrOfcDvsCd lclDspslGdsLstUsgCd "
             "mclDspslGdsLstUsgCd sclDspslGdsLstUsgCd cortAuctnMbrsId aeeEvlAmtMin aeeEvlAmtMax "
             "lwsDspslPrcRateMin lwsDspslPrcRateMax flbdNcntMin flbdNcntMax objctArDtsMin objctArDtsMax "
             "mvprpArtclKndCd mvprpArtclNm mvprpAtchmPlcTypCd lafjOrderBy csNo dspslDxdyYmd fstDspslHm "
             "scndDspslHm thrdDspslHm fothDspslHm dspslPlcNm lwsDspslPrcMin lwsDspslPrcMax grbxTypCd "
             "gdsVendNm fuelKndCd carMdyrMax carMdyrMin carMdlNm sideDvsCd").split()
    return {
        "dma_pageInfo": {"pageNo": page, "pageSize": PAGE_SIZE, "bfPageNo": "", "startRowNo": "",
                         "totalCnt": "", "totalYn": "Y", "groupTotalCount": ""},
        "dma_srchGdsDtlSrchInfo": {
            **dict.fromkeys(blank, ""), "bidDvsCd": "000331", "mvprpRletDvsCd": "00031R",
            "cortAuctnSrchCondCd": "0004601", "cortOfcCd": court, "notifyLoc": "off",
            "pgmId": "PGJ151F01", "cortStDvs": "1", "statNum": 1, "bidBgngYmd": start, "bidEndYmd": end},
    }


def fetch_page(session, court: str, page: int, start: str, end: str) -> tuple[list[dict], dict]:
    try:
        r = session.post(URL, json=_body(court, page, start, end), timeout=30, allow_redirects=False)
        data = r.json().get("data") if r.status_code == 200 else None
    except (requests.RequestException, ValueError, AttributeError) as e:
        raise CourtBlocked(f"응답을 읽지 못함 ({type(e).__name__})") from e
    if not isinstance(data, dict):
        raise CourtBlocked(f"정상 응답이 아님 (HTTP {r.status_code})")
    if data.get("ipcheck") is not True:
        raise CourtBlocked("사이트가 접속을 제한함")
    rows = data.get("dlt_srchResult")
    if not isinstance(rows, list):
        raise CourtBlocked("목록이 없는 응답")
    return rows, data.get("dma_pageInfo") or {}


def collect(courts: dict[str, str], *, now: datetime | None = None, session=None, sleep=time.sleep,
            progress=lambda msg: None, limit: int = MAX_REQUESTS) -> tuple[list[dict], dict]:
    """법원별 목록을 끝까지 읽어 앱 레코드로 돌려준다. 거절되면 CourtBlocked."""
    now = now or datetime.now(KST)
    start, end = (d.strftime("%Y%m%d") for d in (now, now + timedelta(days=14)))
    own = session is None
    session = session or requests.Session()
    if own:
        session.headers.update({"User-Agent": USER_AGENT, "Accept": "application/json"})
    groups: dict[str, list[dict]] = {}
    calls, expected, seen = 0, 0, 0

    def result() -> tuple[list[dict], dict]:
        items = [rec for g in groups.values() if (rec := to_record(g, now))]
        items.sort(key=lambda r: (r["end"], r["id"]))
        return items, {"requests": calls, "rows": seen, "groups": len(groups), "expected": expected,
                       "past": sum(_past(g[0], now) for g in groups.values())}

    for code, name in courts.items():
        page, total = 1, 1
        while (page - 1) * PAGE_SIZE < total:
            if calls >= limit:
                raise CourtBlocked(f"요청 한도 {limit}회를 넘어 멈춤", result())
            if calls:
                sleep(random.uniform(*WAIT))
            try:
                rows, info = fetch_page(session, code, page, start, end)
            except CourtBlocked as e:
                raise CourtBlocked(f"{name} {page}쪽: {e}", result()) from e
            calls += 1
            total = int(info.get("totalCnt") or 0)
            if page == 1:
                expected += int(info.get("groupTotalCount") or 0)
            seen += len(rows)
            for row in rows:
                groups.setdefault(str(row.get("groupmaemulser") or row.get("docid")), []).append(row)
            progress(f"{name} {page}쪽, {len(rows)}줄 (전체 {total}줄)")
            if not rows:
                break
            page += 1
    return result()


SITE = "https://www.courtauction.go.kr/pgj"
# 통계 표의 구분 번호 → 앱의 물건 종류. 겸용과 소계는 섞지 않는다
_STAT_TYPES = {"0": "아파트", "222222": "빌라", "111111": "단독주택", "555": "오피스텔", "5555": "상가", "333333": "토지", "666666": "기타"}


def fetch_stats(period: tuple[str, str], *, session=None, sleep=time.sleep) -> dict:
    """법원이 집계해 공개하는 용도별 매각통계(1년)를 전국과 시도별로 읽는다. 스무 번 남짓 요청한다."""
    session = session or requests.Session()
    session.headers.update({"User-Agent": USER_AGENT, "Accept": "application/json"})

    def post(path: str, body: dict) -> dict:
        try:
            r = session.post(SITE + path, json=body, timeout=30, allow_redirects=False)
            data = r.json().get("data") if r.status_code == 200 else None
        except (requests.RequestException, ValueError, AttributeError) as e:
            raise CourtBlocked(f"통계 응답을 읽지 못함 ({type(e).__name__})") from e
        if not isinstance(data, dict):
            raise CourtBlocked(f"통계가 정상 응답이 아님 (HTTP {r.status_code})")
        return data

    def table(code: str) -> dict:
        data = post("/pgj164/selectRletCortDspslStats.on", {"dma_search": {
            "searchType": "02" if code else "01", "cortOfcCd": "", "adongSdCd": code, "adongSggCd": "",
            "startDate": period[0], "endDate": period[1]}})
        return {_STAT_TYPES[k]: {"tried": int(r["auctnNum"] or 0), "sold": int(r["dspslNum"] or 0),
                                 "appraisal": int(r["aeeEvlGrsAmt"] or 0), "price": int(r["dspslGrsAmt"] or 0)}
                for r in data.get("rletCortDspslStats") or [] if (k := str(r.get("lclAuctnGdsUsgCd"))) in _STAT_TYPES}

    out = {"전국": table("")}
    sleep(random.uniform(*WAIT))
    names = post("/pgjComm/selectAdong.on", {"dma_aDong_search": {"ty": "1", "adongSdCd": ""}})
    rows = next((v for v in names.values() if isinstance(v, list) and v), [])
    for row in rows:
        code = next((str(v) for v in row.values() if re.fullmatch(r"\d{2}", str(v))), "")
        name = next((str(v) for v in row.values() if re.search(r"[시도]$", str(v))), "")
        if not code or not name:
            continue
        sleep(random.uniform(*WAIT))
        key = _SIDO.get(name, name)
        # 옛 이름과 새 이름으로 나뉜 지역은 더한다
        for kind, new in table(code).items():
            old = out.setdefault(key, {}).setdefault(kind, dict.fromkeys(new, 0))
            for k, v in new.items():
                old[k] += v
    return out


def drop_rates(items: list[dict]) -> dict[str, float]:
    """법원마다 한 번 유찰될 때 최저가가 내려가는 비율. 절반 넘게 한 값으로 모일 때만 적는다."""
    seen: dict[str, list[float]] = {}
    for i in items:
        if i["fail"] and 0 < i["min"] < i["appraisal"]:
            seen.setdefault(court_of(i), []).append(round(1 - (i["min"] / i["appraisal"]) ** (1 / i["fail"]), 2))
    out = {}
    for name, rates in seen.items():
        best = max(set(rates), key=rates.count)
        if len(rates) >= 20 and rates.count(best) > len(rates) / 2:
            out[name] = best
    return out


def court_of(rec: dict) -> str:
    return rec["org"].split(" ")[0]


def changes(before: dict[str, list], items: list[dict], now: datetime) -> dict:
    """어제와 오늘 목록을 비교한다. before 는 {id: [최저가, 매각기일, 유찰]}"""
    today, out = now.strftime("%Y-%m-%dT%H:%M"), {"new": [], "price": [], "date": [], "gone": [], "ended": 0}
    live = {i["id"]: i for i in items}
    for i in items:
        old = before.get(i["id"])
        if old is None:
            out["new"].append(i["id"])
            continue
        if old[0] != i["min"]:
            out["price"].append([i["id"], old[0], i["min"]])
        if old[1] != i["end"]:
            out["date"].append([i["id"], old[1], i["end"]])
    for key, old in before.items():
        if key not in live:
            if old[1] < today:
                out["ended"] += 1
            else:  # 기일 전에 목록에서 빠졌다. 취하나 변경일 수 있다
                out["gone"].append(key)
    return out


def closed(before: list[dict], items: list[dict], now: datetime) -> list[dict]:
    """목록에서 빠졌거나 값과 기일이 바뀐 물건의 직전 모습. 나중에 유찰과 취하 사례로 쓴다.
    낙찰 여부는 목록에 없으므로 추측하지 않고, 기일이 지나 빠졌다는 사실만 남긴다."""
    today, live, out = now.strftime("%Y-%m-%dT%H:%M"), {i["id"]: i for i in items}, []
    keep = ("id", "type", "sido", "sigungu", "dong", "org", "appraisal", "min", "fail", "end", "bld", "land", "share")
    for old in before:
        new = live.get(old["id"])
        why = ("ended" if old["end"] < today else "gone") if new is None else "changed" if (old["min"], old["end"], old["fail"]) != (new["min"], new["end"], new["fail"]) else ""
        if why:
            rec = {"day": today[:10], "why": why, **{k: old.get(k) for k in keep}, "flags": [f["code"] for f in old["flags"]]}
            out.append(rec if new is None else {**rec, "to": [new["min"], new["end"], new["fail"]]})
    return out


def _past(row: dict, now: datetime) -> bool:
    """받는 시각에 이미 입찰이 끝난 물건. 빠진 건수를 설명하려고 따로 센다."""
    return _s(row, "maeGiil") + (_s(row, "maeHh1").zfill(4) if _s(row, "maeHh1") else "1000") < now.strftime("%Y%m%d%H%M")


def _won(v) -> int:
    s = re.sub(r"\D", "", str(v or ""))
    return int(s) if s else 0


def _s(row: dict, key: str) -> str:
    return re.sub(r"\s+", " ", str(row.get(key) or "")).strip()


def _sqm(text: str) -> list[float]:
    return [float(x.replace(",", "")) for x in _SQM.findall(text)]


def _type(usage: str, name: str) -> str:
    if usage in ("대지", "임야", "전답", "대지,임야,전답"):
        return "토지"
    # 법원이 상가와 오피스텔을 한 용도로 묶어 준 물건. 이름에 오피스텔이 없으면 상가로 둔다
    if "상가" in usage and "오피스텔" in usage:
        return "오피스텔" if "오피스텔" in name and "상가" not in name else "상가"
    return normalize_type({"cltrUsgSclsCtgrNm": usage, "cltrUsgMclsCtgrNm": usage})


def to_record(rows: list[dict], now: datetime) -> dict | None:
    """한 물건에 묶인 목록(토지와 건물 등) → 앱 레코드 1건."""
    row = rows[0]
    day, hm = _s(row, "maeGiil"), _s(row, "maeHh1").zfill(4)
    case, no = _s(row, "srnSaNo"), _s(row, "maemulSer") or "1"
    if not re.fullmatch(r"\d{8}", day) or not case or _s(row, "lclsUtilCd").startswith("3"):
        return None
    hm = hm if re.fullmatch(r"([01]\d|2[0-3])[0-5]\d", hm) and hm != "0000" else "1000"
    end = f"{day[:4]}-{day[4:6]}-{day[6:]}T{hm[:2]}:{hm[2:]}"
    if end < now.strftime("%Y-%m-%dT%H:%M"):
        return None
    usage = _s(row, "dspslUsgNm")
    si, gu, dong = (_s(row, k) for k in ("hjguSido", "hjguSigu", "hjguDong"))
    # 읍면은 리까지 있어야 어디인지 알 수 있다. 전용 칸이 비면 주소 글에서 찾는다
    ri = _s(row, "hjguRd")
    if not ri and dong.endswith(("읍", "면")):
        m = re.search(re.escape(dong) + r"\s+([가-힣]+\d*리)(?=\s|$)", " ".join(_s(row, k) for k in ("printSt", "convAddr")))
        ri = m[1] if m else ""
    name = " ".join(x for x in (dong, ri, _s(row, "daepyoLotno"), _s(row, "buldNm"), _s(row, "buldList")) if x)
    kind = _type(usage, name)
    appraisal = _won(row.get("gamevalAmt"))
    fail = int(_won(row.get("yuchalCnt")))
    # 유찰된 물건에 최저가가 비어 있으면 감정가로 채우지 않는다. 0 은 앱에서 '비공개'로 보인다
    price = _won(row.get("notifyMinmaePrice1")) or _won(row.get("minmaePrice")) or (0 if fail else appraisal)

    flags: dict[str, dict] = {}
    for r in rows:
        for code in _s(r, "spJogCd").split(","):
            if c := _CONDITIONS.get(code.strip()):
                flags.setdefault(c[0], _flag(*c, "법원 목록의 매각특수조건"))
        text = " ".join(_s(r, k) for k in ("mulBigo", "pjbBuldList", "areaList", "convAddr"))
        for word, c in _WORDS:
            if word.search(text):
                flags.setdefault(c[0], _flag(*c, "법원 목록의 비고 또는 내역에 관련 단어"))
    if fail >= 3:
        flags["failed"] = _flag("failed", "medium", "여러 번 유찰", "싸 보이지만 다른 사람들이 피한 이유가 있을 수 있습니다. 이유를 먼저 찾으세요.", f"유찰 {fail}회")

    unknowns = ["등기부의 권리 순서와 말소기준권리", "입찰보증금 비율 (보통 10%, 재매각은 더 높을 수 있음)"]
    if kind in HOUSING:
        unknowns.insert(1, "임차인과 보증금 (매각물건명세서와 현황조사서에서 확인)")
    building = [a for r in rows for a in _sqm(_s(r, "pjbBuldList"))] if not _s(row, "lclsUtilCd").startswith("1") else []
    land = [a for r in rows if _s(r, "lclsUtilCd").startswith("1") for a in _sqm(_s(r, "pjbBuldList")) or _sqm(_s(r, "areaList"))]
    rec = {
        "id": f"C{_s(row, 'boCd')}-{_s(row, 'saNo')}-{no}", "src": "court",
        "mgmtNo": case + (f" ({no})" if no != "1" else ""),
        "name": name + (f" 외 {len(rows) - 1}" if len(rows) > 1 else ""),
        "type": kind, "usage": usage, "sido": si, "sigungu": gu, "dong": dong,
        "kind": "법원경매", "org": " ".join(x for x in (_s(row, "jiwonNm"), _s(row, "jpDeptNm")) if x),
        "appraisal": appraisal, "min": price, "fail": fail, "start": end, "end": end,
        "land": round(sum(land), 2), "bld": round(sum(building), 2), "share": "share" in flags,
        "status": "매각기일 예정", "thumb": "",
        "flags": sorted(flags.values(), key=lambda f: f["level"] != "high"),
        "unknowns": unknowns, "market": None,
    }
    if pos := to_wgs84(_won(row.get("xCordi")), _won(row.get("yCordi"))):
        rec["lat"], rec["lng"] = pos
    return tidy(rec)


# 목록에 옛 이름과 줄임말이 섞여 온다. 찾기 버튼과 같은 이름으로 맞춘다
_SIDO = {"서울": "서울특별시", "부산": "부산광역시", "대구": "대구광역시", "인천": "인천광역시", "광주": "광주광역시",
         "대전": "대전광역시", "울산": "울산광역시", "세종": "세종특별자치시", "경기": "경기도", "강원": "강원특별자치도",
         "강원도": "강원특별자치도", "충북": "충청북도", "충남": "충청남도", "전북": "전북특별자치도", "전라북도": "전북특별자치도",
         "전남": "전라남도", "경북": "경상북도", "경남": "경상남도", "제주": "제주특별자치도", "제주도": "제주특별자치도"}
_MOVABLE = re.compile(r"동력선|총톤수|차대일련번호|어선번호|선적항|어업의 *(?:종류|시기|방법)|어 업 의|양식업|양식어업|면허 *(?:번호|년월일)|광업권|광업지적")
# 목록 글 끝에 사람 이름이 붙는 자리. 이름과 그 뒤를 버린다
_PERSON = re.compile(r"[(,]? *(?:공유자|채무자|소유자|집행관|매각 *지분).*$")
_PHONE = re.compile(r"\(?0\d{1,2}[-. )]*\d{3,4}[-. ]\d{4}\)?")


def tidy(rec: dict) -> dict | None:
    """부동산이 아닌 물건은 버리고, 지역 이름을 맞추고, 전화번호와 사람 이름을 지운다. 여러 번 해도 결과가 같다."""
    if _MOVABLE.search(rec["name"]) or re.search(r"자동차|중기|선박", rec["usage"]):
        return None
    sido = rec["sido"]
    if sido == "전남광주통합특별시":  # 찾기에서는 광주와 전남을 나눠 보여 준다
        sido = "광주광역시" if rec["sigungu"] in ("동구", "서구", "남구", "북구", "광산구") else "전라남도"
    out = {**rec, "sido": _SIDO.get(sido, sido), "name": _PERSON.sub("", _PHONE.sub("", rec["name"])).strip()}
    # 천원 단위 올림 정도의 차이는 정상이다
    note = "최저가가 감정가보다 높은 이유 (법원 공고 원문에서 확인)"
    if rec["appraisal"] and rec["min"] > rec["appraisal"] * 1.001 and note not in rec["unknowns"]:
        out["unknowns"] = [*rec["unknowns"], note]
    return out


def to_wgs84(x: float, y: float) -> tuple[float, float] | None:
    """목록의 좌표(KATEC, 베셀 타원체) → 위도와 경도."""
    if not (0 < x < 900_000 and 0 < y < 1_200_000):
        return None
    a, f = 6377397.155, 1 / 299.1528128
    k0, lat0, lon0 = 0.9999, math.radians(38), math.radians(128)
    e2 = f * (2 - f)
    ep2 = e2 / (1 - e2)

    def arc(p: float) -> float:
        return a * ((1 - e2 / 4 - 3 * e2**2 / 64 - 5 * e2**3 / 256) * p
                    - (3 * e2 / 8 + 3 * e2**2 / 32 + 45 * e2**3 / 1024) * math.sin(2 * p)
                    + (15 * e2**2 / 256 + 45 * e2**3 / 1024) * math.sin(4 * p) - 35 * e2**3 / 3072 * math.sin(6 * p))

    m = arc(lat0) + (y - 600_000) / k0
    p = lat0
    for _ in range(8):
        p += (m - arc(p)) / a
    s, c, t = math.sin(p), math.cos(p), math.tan(p) ** 2
    n, r = a / math.sqrt(1 - e2 * s * s), a * (1 - e2) / (1 - e2 * s * s) ** 1.5
    d, cc = (x - 400_000) / (n * k0), ep2 * c * c
    lat = p - n * math.tan(p) / r * (d**2 / 2 - (5 + 3 * t + 10 * cc - 4 * cc**2 - 9 * ep2) * d**4 / 24
                                     + (61 + 90 * t + 298 * cc + 45 * t * t) * d**6 / 720)
    lon = lon0 + (d - (1 + 2 * t + cc) * d**3 / 6 + (5 - 2 * cc + 28 * t + 24 * t * t) * d**5 / 120) / c
    # 베셀 → WGS84 (국토지리정보원 7개 변환값)
    n = a / math.sqrt(1 - e2 * math.sin(lat) ** 2)
    v = (n * math.cos(lat) * math.cos(lon), n * math.cos(lat) * math.sin(lon), n * (1 - e2) * math.sin(lat))
    rx, ry, rz = (math.radians(q / 3600) for q in (1.16, -2.31, -1.63))
    q = 1 + 6.43e-6
    X = -115.80 + q * (v[0] - rz * v[1] + ry * v[2])
    Y = 474.99 + q * (rz * v[0] + v[1] - rx * v[2])
    Z = 674.11 + q * (-ry * v[0] + rx * v[1] + v[2])
    a2, f2 = 6378137.0, 1 / 298.257223563
    e2, h = f2 * (2 - f2), math.hypot(X, Y)
    lat = math.atan2(Z, h * (1 - e2))
    for _ in range(5):
        lat = math.atan2(Z + e2 * a2 / math.sqrt(1 - e2 * math.sin(lat) ** 2) * math.sin(lat), h)
    lat, lng = math.degrees(lat), math.degrees(math.atan2(Y, X))
    return (round(lat, 5), round(lng, 5)) if 33 < lat < 39 and 124 < lng < 132 else None
