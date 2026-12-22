"""
modules/public_sale/app_feed.py
온비드 API 원본 → 앱이 읽는 공개 JSON 레코드.

원칙
- API 가 준 값만 쓴다. 없는 값은 만들지 않고 '확인 필요(unknowns)'로 남긴다.
- 상세 응답에는 임차인·권리자·점유자 성명이 들어 있다. 앱에는 절대 내보내지 않는다.
  자유서술 문장에도 이름이 섞일 수 있어 원문 대신 '어느 항목에서 어떤 단어가 나왔는지'만 남긴다.
- 위험 신호가 없다고 '안전'이라고 표현하지 않는다.
"""
from __future__ import annotations

import re
from typing import Any

from modules.public_sale.onbid_client import normalize_type, parse_dt, parse_num, parse_won

HOUSING = {"아파트", "빌라", "오피스텔", "단독주택"}
SEIZED = "0007"  # 압류재산: 권리관계 정보가 API 로 제공되는 유일한 재산유형

# 말소기준권리가 될 수 있는 등기 (가장 빠른 것이 기준)
_BASE_RIGHTS = re.compile(r"근저당|저당|가압류|압류|담보가등기|경매개시")
_FARM = re.compile(r"^(전|답|과수원)$|농지")

# (단어, 코드, 단계, 제목, 설명)
_KEYWORDS = (
    ("유치권", "lien", "high", "유치권 관련 문구",
     "공사대금 등을 받을 때까지 점유를 주장할 수 있는 권리입니다. 낙찰자가 부담할 수 있어 성립 여부 확인이 필요합니다."),
    ("분묘", "grave", "high", "분묘 관련 문구",
     "묘지가 있으면 토지 사용이 제한되고 이장이 어려울 수 있습니다."),
    ("위반건축물", "illegal", "medium", "위반건축물 문구",
     "이행강제금과 원상복구 의무를 이어받을 수 있고 대출이 제한될 수 있습니다."),
    ("맹지", "landlocked", "medium", "맹지 문구",
     "도로에 접하지 않으면 건축이 어렵습니다. 지적도와 진입로를 확인하세요."),
    ("토지거래허가", "permit", "medium", "토지거래허가 문구",
     "허가 대상인지, 공매 취득 시 예외가 적용되는지 확인이 필요합니다."),
    ("농지취득자격증명", "farm", "medium", "농지취득자격증명 필요",
     "정해진 기한 안에 증명을 내지 못하면 매각이 취소되고 보증금을 잃을 수 있습니다."),
)

_TEXT_FIELDS = (
    ("pytnMtrsCont", "유의사항"), ("icdlCdtnCont", "부대조건"), ("utlzPscdCont", "이용현황"),
    ("cltrEtcCont", "기타정보"), ("dsplVldCont", "매각으로 소멸되지 않는 권리"),
    ("purrQlfcCont", "매수인 자격"), ("locVntyPscdCont", "위치 및 부근현황"),
)
_NOTICE_FIELDS = (
    ("ersrExclRgtCont", "말소제외권리"), ("sttyEbrVldCont", "법정지상권"),
    ("pytnMtrsCont", "유의사항"), ("etcSmryCont", "기타요약"),
)
_EMPTY = re.compile(r"^(해당\s*(사항)?\s*없음|없음|없습니다|미상|-|\.|)$")


def _text(v: Any) -> str:
    s = re.sub(r"\s+", " ", str(v or "")).strip()
    return "" if _EMPTY.match(s) else s


def _rows(v: Any) -> list[dict]:
    """목록 필드는 list / dict / {'item': [...]} 어느 형태로도 올 수 있다."""
    if isinstance(v, dict):
        inner = v.get("item")
        return _rows(inner) if isinstance(inner, (list, dict)) else [v]
    return [r for r in v if isinstance(r, dict)] if isinstance(v, list) else []


def _flag(code: str, level: str, title: str, why: str, evidence: str) -> dict:
    return {"code": code, "level": level, "title": title, "why": why, "evidence": evidence}


def _date(v: Any) -> str:
    return parse_dt(v)[:10]


def analyze_risks(raw: dict, detail: dict | None) -> tuple[list[dict], list[str]]:
    """(위험 신호, 아직 확인되지 않은 항목). detail=None 이면 상세를 못 받은 것."""
    d = detail or {}
    flags: list[dict] = []
    unknowns: list[str] = []
    item_type = normalize_type(raw)
    seized = str(raw.get("prptDivCd") or "") == SEIZED
    is_housing = item_type in HOUSING

    if str(raw.get("alcYn") or "").upper() == "Y":
        flags.append(_flag("share", "high", "지분 매각",
                           "부동산 전체가 아니라 일부 지분만 삽니다. 단독 사용과 처분, 대출이 어렵습니다.",
                           "온비드 지분물건여부: Y"))

    if "매수" in _text(raw.get("evcRsbyTrgtCont")):
        flags.append(_flag("evict", "medium", "인도(명도)는 매수인 책임",
                           "점유자가 있으면 직접 내보내야 합니다. 비용과 기간을 미리 잡아 두세요.",
                           "온비드 인도 책임 항목"))

    if parse_num(raw.get("usbdNft")) >= 3:
        flags.append(_flag("failed", "medium", "여러 번 유찰",
                           "싸 보이지만 다른 사람들이 피한 이유가 있을 수 있습니다. 이유를 먼저 찾으세요.",
                           f"유찰 {int(parse_num(raw.get('usbdNft')))}회"))

    small = _text(raw.get("cltrUsgSclsCtgrNm"))
    grounds = [_text(r.get("clandCont")) for r in _rows(d.get("sqmsList"))]
    if _FARM.search(small) or (item_type == "토지" and any(_FARM.search(g) for g in grounds)):
        flags.append(_flag("farm", "medium", "농지취득자격증명 필요 가능성",
                           "정해진 기한 안에 증명을 내지 못하면 매각이 취소되고 보증금을 잃을 수 있습니다.",
                           "지목 또는 용도가 농지"))

    if detail is None:
        unknowns.append("온비드 상세정보를 아직 불러오지 못했습니다. 원문을 확인하세요.")
        unknowns.append("등기부등본의 권리관계")
        if is_housing:
            unknowns.append("임차인과 점유자")
        return flags, unknowns

    papers = _rows(d.get("papsInf"))
    survived = _text(d.get("dsplVldCont")) or any(_text(p.get("ersrExclRgtCont")) for p in papers)
    if survived:
        flags.append(_flag("survive", "high", "매각 후에도 남는 권리 기재",
                           "낙찰 후에도 없어지지 않는 권리가 적혀 있습니다. 내용을 원문에서 꼭 읽어 보세요.",
                           "공매재산명세서 또는 매각유효내용"))
    if any(_text(p.get("sttyEbrVldCont")) for p in papers):
        flags.append(_flag("superficies", "high", "법정지상권 기재",
                           "토지를 사도 그 위 건물을 철거하지 못하거나 사용이 제한될 수 있습니다.",
                           "공매재산명세서 법정지상권 항목"))

    texts = [(label, _text(d.get(k))) for k, label in _TEXT_FIELDS]
    texts += [(label, _text(p.get(k))) for p in papers for k, label in _NOTICE_FIELDS]
    have = {f["code"] for f in flags}
    for word, code, level, title, why in _KEYWORDS:
        where = sorted({label for label, t in texts if word in t.replace(" ", "")})
        if where and code not in have:
            flags.append(_flag(code, level, title, why, f"{', '.join(where)}에 '{word}' 언급"))

    if not seized:
        unknowns.append("등기부등본의 권리관계 (압류재산이 아니면 온비드가 권리정보를 제공하지 않습니다)")
        if is_housing:
            unknowns.append("임차인과 점유자")
        return flags, unknowns

    # ── 압류재산: 전입일과 말소기준권리일 비교 ──
    base_dates = [
        _date(r.get("rgstYmd")) for r in _rows(d.get("rgstPrmrInfList"))
        if _BASE_RIGHTS.search(_text(r.get("irstDivNm")))
    ]
    base = min((x for x in base_dates if x), default="")
    tenants = [r for r in _rows(d.get("leasInfList")) + _rows(d.get("ocpyRelList"))
               if _date(r.get("mvinYmd")) or parse_won(r.get("bidGrteeAmt") or r.get("acpmGrteeAmt"))]
    move_ins = [_date(r.get("mvinYmd")) for r in tenants if _date(r.get("mvinYmd"))]
    if tenants:
        early = min(move_ins, default="")
        if early and base and early < base:
            flags.append(_flag("tenant_senior", "high", "대항력 있는 임차인 가능성",
                               "전입일이 말소기준권리보다 빠릅니다. 배분받지 못한 보증금을 낙찰자가 떠안을 수 있습니다.",
                               f"전입 {early}, 가장 빠른 저당·압류 {base}"))
        else:
            flags.append(_flag("tenant", "medium", "임차인 또는 점유자 있음",
                               "전입일, 확정일자, 배분요구 여부를 등기부와 함께 대조하세요.",
                               f"전입 {early}" if early else "전입일 미기재"))
    elif is_housing:
        unknowns.append("임차인 (온비드에 기재된 임차인이 없지만 전입세대확인서로 재확인 필요)")
    if not base:
        unknowns.append("말소기준권리 날짜")
    unknowns.append("체납 관리비와 실제 내부 상태")
    return flags, unknowns


def _https(url: Any) -> str:
    s = str(url or "").strip()
    return s if re.match(r"^https://[\w.-]*onbid\.co\.kr/", s) else ""


def build_record(raw: dict, detail: dict | None, market: dict | None = None) -> dict | None:
    """앱 레코드 1건. 관리번호나 입찰 마감일이 없으면 None."""
    mgmt = str(raw.get("cltrMngNo") or "").strip()
    end = parse_dt(raw.get("cltrBidEndDt"))
    if not mgmt or not end:
        return None
    flags, unknowns = analyze_risks(raw, detail)
    flags.sort(key=lambda f: f["level"] != "high")  # 심각한 신호가 항상 먼저 보이게
    si, gu, dong = (str(raw.get(k) or "").strip() for k in ("lctnSdnm", "lctnSggnm", "lctnEmdNm"))
    share = str(raw.get("alcYn") or "").upper() == "Y"
    return {
        "id": f"{mgmt}_{raw.get('pbctCdtnNo') or 0}",
        "mgmtNo": mgmt,
        "name": str(raw.get("onbidCltrNm") or "").strip(),
        "type": normalize_type(raw),
        "usage": _text(raw.get("cltrUsgSclsCtgrNm")),
        "sido": si, "sigungu": gu, "dong": dong,
        "kind": _text(raw.get("prptDivNm")),
        "org": _text(raw.get("orgNm")),
        "appraisal": parse_won(raw.get("apslEvlAmt")),
        "min": parse_won(raw.get("lowstBidPrcIndctCont")),
        "fail": int(parse_num(raw.get("usbdNft"))),
        "start": parse_dt(raw.get("cltrBidBgngDt")),
        "end": end,
        "land": parse_num(raw.get("landSqms")),
        "bld": parse_num(raw.get("bldSqms")),
        "share": share,
        "status": _text(raw.get("pbctStatNm")),
        "thumb": _https(raw.get("thnlImgUrlAdr")),
        "flags": flags,
        "unknowns": unknowns,
        # 지분 물건은 전체 시세와 비교하면 오해를 부르므로 시세를 붙이지 않는다
        "market": None if share else market,
    }


def lawd_code(raw: dict) -> str:
    """PNU 앞 5자리 = 법정동 시군구 코드."""
    m = re.match(r"\d{5}", str(raw.get("ltnoPnu") or ""))
    return m.group(0) if m else ""
