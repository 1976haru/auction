"""
scripts/app_sample.py
앱 화면 개발용 가상 물건. 온비드 API 응답과 같은 모양으로 만들어 실데이터와 같은 변환을 거친다.

실제 물건으로 오해하지 않도록 이름에 모두 '예시'를 넣고 payload.mode 를 'sample' 로 둔다.
출시 빌드 스크립트(mobile/scripts/build-web.mjs --release)는 sample 데이터를 거부한다.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

KST = timezone(timedelta(hours=9))
NOW = datetime.now(KST).replace(minute=0, second=0, microsecond=0)

# (이름, 소분류, 중분류, 시도, 시군구, 동, 감정가, 최저가, 유찰, 마감 D+, 토지㎡, 건물㎡, 재산유형, 시세 만원, 특이사항)
_ROWS = [
    ("예시 한빛아파트 101동 804호", "아파트", "주거용건물", "경기도", "수원시 영통구", "매탄동", 420_000_000, 336_000_000, 2, 3, 31.2, 59.9, "압류재산", 41500, "tenant_late"),
    ("예시 푸른빌라 3층 302호", "다세대주택", "주거용건물", "서울특별시", "관악구", "봉천동", 265_000_000, 185_500_000, 3, 2, 22.8, 46.5, "압류재산", 25800, "tenant_early"),
    ("예시 강변오피스텔 1207호", "오피스텔", "상가용및업무용건물", "서울특별시", "영등포구", "당산동", 198_000_000, 178_200_000, 1, 6, 6.1, 27.4, "기타일반재산", 19400, ""),
    ("예시 들녘 농지", "답", "토지", "충청남도", "논산시 연무읍", "마산리", 74_000_000, 37_000_000, 5, 5, 1983.0, 0, "압류재산", 0, "farm"),
    ("예시 송도아파트 2203호", "아파트", "주거용건물", "인천광역시", "연수구", "송도동", 690_000_000, 621_000_000, 1, 9, 42.0, 84.9, "압류재산", 70200, "clean"),
    ("예시 역세권 1층 상가", "근린생활시설", "상가용및업무용건물", "부산광역시", "해운대구", "우동", 510_000_000, 306_000_000, 4, 4, 18.0, 51.7, "신탁재산", 0, "lien"),
    ("예시 가족 공유 주택 2분의 1", "단독주택", "주거용건물", "대전광역시", "서구", "갈마동", 240_000_000, 168_000_000, 3, 7, 198.0, 132.0, "압류재산", 0, "share"),
    ("예시 새솔아파트 506호", "아파트", "주거용건물", "경기도", "화성시", "새솔동", 385_000_000, 385_000_000, 0, 13, 38.5, 74.8, "압류재산", 40100, "clean"),
    ("예시 산기슭 임야", "임야", "토지", "강원특별자치도", "홍천군 서면", "팔봉리", 58_000_000, 34_800_000, 4, 11, 6612.0, 0, "압류재산", 0, "grave"),
    ("예시 관사 건물", "단독주택", "주거용건물", "전북특별자치도", "전주시 완산구", "효자동", 312_000_000, 280_800_000, 1, 16, 264.0, 148.0, "공유재산", 0, ""),
    ("예시 테크노 공장동", "공장", "산업용및기타특수용건물", "경상남도", "김해시 진영읍", "본산리", 1_450_000_000, 1_015_000_000, 3, 8, 1650.0, 940.0, "압류재산", 0, "illegal"),
    ("예시 주공아파트 412호", "아파트", "주거용건물", "대구광역시", "달서구", "상인동", 215_000_000, 150_500_000, 3, 1, 34.1, 49.8, "압류재산", 20800, "tenant_late"),
    ("예시 은행빌라 201호", "연립주택", "주거용건물", "경기도", "성남시 중원구", "은행동", 178_000_000, 160_200_000, 1, 10, 29.4, 51.3, "압류재산", 17600, "clean"),
    ("예시 도로변 대지", "대지", "토지", "광주광역시", "광산구", "수완동", 330_000_000, 297_000_000, 1, 18, 231.0, 0, "국유재산", 0, ""),
    ("예시 바다뷰 오피스텔 903호", "오피스텔", "상가용및업무용건물", "제주특별자치도", "제주시", "연동", 162_000_000, 113_400_000, 3, 5, 5.3, 24.9, "압류재산", 13900, "tenant_early"),
    ("예시 구도심 다가구", "다가구주택", "주거용건물", "서울특별시", "성북구", "정릉동", 980_000_000, 784_000_000, 2, 12, 165.0, 291.0, "압류재산", 0, "superficies"),
]
_KIND_CODE = {"압류재산": "0007", "국유재산": "0010", "기타일반재산": "0005", "공유재산": "0002", "신탁재산": "0005"}


def _compact(days: int, hour: int = 17) -> str:
    return (NOW + timedelta(days=days)).replace(hour=hour).strftime("%Y%m%d%H%M")


def _detail(case: str) -> dict:
    mortgage = [{"irstDivNm": "근저당권", "rgstYmd": "20200612", "inprStngAmt": 180_000_000}]
    lease = {"irstDivNm": "임차인", "bidGrteeAmt": 90_000_000}
    paper = {}
    d: dict = {"rgstPrmrInfList": mortgage}
    if case == "tenant_early":
        d["leasInfList"] = [{**lease, "mvinYmd": "20181105", "cfmtnYmd": "20181105"}]
    elif case == "tenant_late":
        d["leasInfList"] = [{**lease, "mvinYmd": "20220318", "cfmtnYmd": "20220318"}]
    elif case == "farm":
        d["purrQlfcCont"] = "농지취득자격증명 제출 필요"
    elif case == "lien":
        d["pytnMtrsCont"] = "유치권 신고 있음. 성립 여부는 불분명"
    elif case == "grave":
        d["utlzPscdCont"] = "분묘 수기 소재"
    elif case == "illegal":
        d["pytnMtrsCont"] = "위반건축물 등재"
    elif case == "superficies":
        paper["sttyEbrVldCont"] = "제시외 건물 관련 법정지상권 성립 여지"
    if paper:
        d["papsInf"] = [paper]
    return d


def sample_payload() -> dict:
    from scripts.export_app_data import build_payload

    raws, details, prices = [], {}, {}
    for i, (name, small, mid, si, gu, dong, appr, low, fail, due, land, bld, kind, market, case) in enumerate(_ROWS, 1):
        no = f"SAMPLE-{i:04d}"
        raws.append({
            "cltrMngNo": no, "pbctCdtnNo": i, "onbidCltrNm": name,
            "cltrUsgSclsCtgrNm": small, "cltrUsgMclsCtgrNm": mid,
            "lctnSdnm": si, "lctnSggnm": gu, "lctnEmdNm": dong,
            "apslEvlAmt": appr, "lowstBidPrcIndctCont": f"{low:,}", "usbdNft": fail,
            "cltrBidBgngDt": _compact(due - 2, 10), "cltrBidEndDt": _compact(due),
            "landSqms": land, "bldSqms": bld, "prptDivCd": _KIND_CODE[kind], "prptDivNm": kind,
            "orgNm": "예시 기관", "pbctStatNm": "입찰준비중" if due > 2 else "입찰진행중",
            "alcYn": "Y" if case == "share" else "N", "evcRsbyTrgtCont": "매수인" if bld else "",
        })
        details[f"{no}_{i}"] = _detail(case)
        if market:
            m = market * 10000
            prices[no] = {"median": m, "low": int(m * 0.94), "high": int(m * 1.07), "count": 4 + i % 5,
                          "lastDate": (NOW - timedelta(days=20)).strftime("%Y-%m-%d"), "months": 6}
    return build_payload(raws, details, lambda r: prices.get(r["cltrMngNo"]), mode="sample", total=len(raws))
