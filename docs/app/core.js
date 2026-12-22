/* docs/app/core.js
   화면과 무관한 에이전트 로직. 브라우저(window.Core)와 node 테스트에서 함께 쓴다.
   전부 기기 안에서 계산하고 어디로도 전송하지 않는다. */
"use strict";
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.Core = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const EOK = 100000000;
  const MAN = 10000;

  // ── 표시 ──
  function won(n) {
    if (!n) return "비공개";
    const eok = Math.floor(n / EOK);
    const man = Math.round((n % EOK) / MAN);
    if (man === 10000) return `${(eok + 1).toLocaleString()}억`;
    if (!eok && !man) return `${Math.round(n).toLocaleString()}원`;
    return [eok ? `${eok.toLocaleString()}억` : "", man ? `${man.toLocaleString()}만` : ""].filter(Boolean).join(" ");
  }
  function signedWon(n) { return n === 0 ? "0원" : (n < 0 ? "-" : "") + won(Math.abs(n)); }
  function validItem(it) {
    return !!it && [it.id, it.name, it.end, it.sido, it.sigungu, it.dong].every((v) => typeof v === "string") && !!it.id
      && /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(it.end) && Array.isArray(it.flags) && Array.isArray(it.unknowns);
  }
  function daysLeft(iso, now) {
    const end = new Date(iso.length > 10 ? iso + ":00+09:00" : iso + "T23:59:00+09:00");
    if (end < now) return -1;
    const day = (d) => Math.floor((d.getTime() + 9 * 3600e3) / 86400e3);
    return day(end) - day(now);
  }
  function dday(iso, now) {
    const d = daysLeft(iso, now);
    return d < 0 ? "마감" : d === 0 ? "오늘 마감" : `D-${d}`;
  }
  function ratio(it) { return it.min && it.appraisal ? it.min / it.appraisal : null; }
  // 떠안을 보증금까지 더해야 진짜 산 값이다
  function realPrice(it) { return it.min ? it.min + (it.take || 0) : 0; }
  function gap(it) { return it.market && it.min ? it.market.median - realPrice(it) : null; }

  function riskLevel(it) {
    if (it.flags.some((f) => f.level === "high")) return "high";
    if (it.flags.length) return "medium";
    return it.src === "court" && !it.rights ? "unchecked" : "none"; // 목록만 받은 법원 물건은 권리를 아직 모른다
  }
  const RISK_LABEL = { high: "위험 신호", medium: "주의", none: "발견된 신호 없음", unchecked: "권리 확인 전" };

  // ── 자연어 → 조건 ──
  const SIDO = {
    서울: "서울", 경기: "경기", 인천: "인천", 부산: "부산", 대구: "대구", 광주: "광주", 대전: "대전",
    울산: "울산", 세종: "세종", 강원: "강원", 충북: "충청북", 충남: "충청남", 전북: "전북", 전남: "전남",
    경북: "경상북", 경남: "경상남", 제주: "제주",
  };
  const SIDO_ALIASES = {
    전남: ["전라남", "전남"], 전북: ["전라북", "전북"], 광주: ["광주광역", "전남광주"],
  };
  const TYPES = [
    ["아파트", "아파트"], ["오피스텔", "오피스텔"], ["빌라", "빌라"], ["다세대", "빌라"], ["연립", "빌라"],
    ["단독", "단독주택"], ["다가구", "단독주택"], ["주택", "주택"], ["상가", "상가"], ["공장", "공장/창고"],
    ["창고", "공장/창고"], ["토지", "토지"], ["땅", "토지"], ["임야", "토지"], ["농지", "토지"],
  ];
  const HOUSING = ["아파트", "빌라", "오피스텔", "단독주택"];
  const EXCLUDES = [
    ["지분", ["share"], "지분 제외"], ["유치권", ["lien"], "유치권 제외"],
    ["임차인", ["tenant", "tenant_senior"], "임차인 제외"], ["세입자", ["tenant", "tenant_senior"], "임차인 제외"],
    ["대항력", ["tenant_senior"], "대항력 임차인 제외"], ["법정지상권", ["superficies"], "법정지상권 제외"],
    ["분묘", ["grave"], "분묘 제외"], ["농지", ["farm"], "농지 제외"],
  ];

  // "3억 5천만", "3.5억", "8000만", "8천만원" → 원
  function parseMoney(s) {
    const t = s.replace(/[,\s원]/g, "");
    const m = t.match(/^(?:(\d+(?:\.\d+)?)억)?(?:(\d+(?:\.\d+)?)천만?)?(?:(\d+)만)?$/);
    if (!m || (!m[1] && !m[2] && !m[3])) return null;
    return Math.round((+(m[1] || 0)) * EOK + (+(m[2] || 0)) * 1000 * MAN + (+(m[3] || 0)) * MAN);
  }
  const MONEY = "(\\d[\\d.,]*\\s*억(?:\\s*\\d[\\d.,]*\\s*천만?)?(?:\\s*\\d[\\d,]*\\s*만)?|\\d[\\d.,]*\\s*천만|\\d[\\d,]*\\s*만)\\s*원?";

  function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

  function parseQuery(text, items) {
    const raw = (text || "").trim();
    let q = raw;
    const cond = { exclude: [] };
    const labels = [];
    const add = (label) => { if (!labels.includes(label)) labels.push(label); };
    const eat = (s) => { q = q.replace(s, " "); };

    // 제외 조건을 먼저 떼어 내야 '농지 제외'가 '토지 찾기'로 읽히지 않는다
    const neg = "(?:이|가|은|는|을|를|도|매각|물건|있는)*\\s*(?:것은|거는|건)?\\s*(?:제외|빼|뺀|없는|없이|말고|아닌)[가-힣]*";
    for (const [word, codes, label] of EXCLUDES) {
      const re = new RegExp(`${word}(?=(?:\\s*(?:,|와|과|이랑|하고|및)?\\s*(?:지분|유치권|임차인|세입자|대항력|법정지상권|분묘|농지))*\\s*${neg})`);
      if (re.test(q)) { cond.exclude.push(...codes); add(label); }
    }
    if (cond.exclude.length) {
      const words = EXCLUDES.map((e) => e[0]).join("|");
      eat(new RegExp(`(?:(?:${words})\\s*(?:,|와|과|이랑|하고|및)?\\s*)+${neg}`, "g"));
    }
    if (/(위험|고위험)[^,]{0,6}(제외|빼|없는|낮은|적은)|안전한|저위험/.test(q)) {
      cond.noHigh = true; add("위험 신호 있는 물건 제외");
      eat(/(고?위험[^,]{0,6}(제외|빼|없는|낮은|적은)[가-힣]*|안전한|저위험)/);
    }

    let m = q.match(new RegExp(`${MONEY}\\s*(?:에서|부터|~|-)\\s*${MONEY}`));
    if (m) {
      cond.minPrice = parseMoney(m[1]); cond.maxPrice = parseMoney(m[2]);
      add(`최저가 ${won(cond.minPrice)}~${won(cond.maxPrice)}`); eat(m[0]);
    } else if ((m = q.match(new RegExp(`${MONEY}\\s*(이상|넘는|초과)`)))) {
      cond.minPrice = parseMoney(m[1]); add(`최저가 ${won(cond.minPrice)} 이상`); eat(m[0]);
    } else if ((m = q.match(new RegExp(`${MONEY}\\s*(이하|미만|아래|안쪽|까지|이내|으로|로|짜리)?`)))) {
      cond.maxPrice = parseMoney(m[1]); add(`최저가 ${won(cond.maxPrice)} 이하`); eat(m[0]);
    }
    if ((m = q.match(/(\d+)\s*(?:번|회)\s*(?:이상)?\s*유찰|유찰\s*(\d+)\s*(?:번|회)/))) {
      cond.minFail = +(m[1] || m[2]); add(`유찰 ${cond.minFail}회 이상`); eat(m[0]);
    } else if (/유찰/.test(q)) { cond.minFail = 1; add("유찰 1회 이상"); eat(/유찰(된|한)?/); }
    if ((m = q.match(/(\d+)\s*일\s*(?:이내|안|내)/))) {
      cond.maxDays = +m[1]; add(`${m[1]}일 안에 마감`); eat(m[0]);
    } else if (/이번\s*주|임박|곧\s*마감/.test(q)) {
      cond.maxDays = 7; add("7일 안에 마감"); eat(/이번\s*주|(마감\s*)?임박(한)?|곧\s*마감/);
    }
    if ((m = q.match(/감정가(?:의|보다|대비)?\s*(\d{2})\s*(?:%|퍼센트|프로)\s*(?:이하|아래)?/))) {
      cond.maxRatio = +m[1] / 100; add(`감정가의 ${m[1]}% 이하`); eat(m[0]);
    } else if (/반값|절반/.test(q)) { cond.maxRatio = 0.5; add("감정가의 50% 이하"); eat(/반값|절반/); }
    if (/시세보다|저평가|시세\s*차익|차익/.test(q)) {
      cond.underMarket = true; add("최근 실거래 중앙값보다 최저가가 낮음");
      eat(/시세보다\s*(싼|낮은|저렴한)?|저평가(된)?|시세\s*차익|차익(이)?\s*(큰|많은)?/);
    }

    for (const [k, v] of Object.entries(SIDO)) {
      const re = new RegExp(`${k}(특별자치도|특별자치시|특별시|광역시|도|시)?(?![가-힣]*동)`);
      if (re.test(q)) { cond.sido = k; add(k); eat(re); break; }
      if (q.includes(v)) { cond.sido = k; add(k); eat(new RegExp(v + "도?")); break; }
    }
    // 시군구·동은 실제 물건에 있는 이름만 인식한다
    const parts = new Set();
    (items || []).forEach((it) => `${it.sigungu} ${it.dong}`.split(" ").forEach((p) => p.length > 1 && parts.add(p)));
    for (const p of [...parts].sort((a, b) => b.length - a.length)) {
      const short = p.length > 2 ? p.replace(/(시|군|구|읍|면|동|리)$/, "") : p;
      const re = new RegExp(`(^|\\s)(${escapeRe(p)}|${escapeRe(short)})(?=\\s|에|의|쪽|$)`);
      if (re.test(q)) { cond.area = p; add(p); eat(re); break; }
    }
    if (/법원\s*경매|법원/.test(q)) { cond.src = "court"; add("법원경매"); eat(/법원\s*(경매)?/); }
    else if (/공매|온비드/.test(q)) { cond.src = "onbid"; add("공매"); eat(/공매|온비드/); }
    for (const [word, type] of TYPES) {
      if (q.includes(word)) { cond.type = type; add(type === "주택" ? "주거용 전체" : type); eat(new RegExp(word + "들?")); break; }
    }

    const rest = q.replace(/찾아\s*(줘|주세요|봐)?|보여\s*(줘|주세요)?|알려\s*(줘|주세요)?|추천\s*(해\s*줘|해)?|물건|매물|경매|공매|싼|저렴한|괜찮은|좋은|중에서|중|에서|에|의|만|인|된|있는|나온|것|거|조건|으로|이하|좀|요/g, " ")
      .replace(/[,.?!~]/g, " ").replace(/\s+/g, " ").trim();
    return { raw, cond, labels, rest };
  }

  function inSido(it, key) {
    return (SIDO_ALIASES[key] || [SIDO[key]]).some((n) => n && it.sido.startsWith(n));
  }

  // ── 선택 버튼: 주소의 값이 문장에서 읽은 조건보다 우선한다. 빈 값은 '전체'로 되돌린다는 뜻 ──
  const FILTERS = { src: "src", sido: "sido", area: "area", type: "type", max: "maxPrice", fail: "minFail", days: "maxDays", safe: "noHigh" };
  const NUMERIC = ["max", "fail", "days"];
  function applyFilters(cond, params) {
    const out = { ...cond };
    for (const [p, key] of Object.entries(FILTERS)) {
      if (!params.has(p)) continue;
      const v = params.get(p);
      if (!v || (NUMERIC.includes(p) && !(+v > 0))) delete out[key];
      else out[key] = NUMERIC.includes(p) ? +v : p === "safe" ? true : v;
    }
    if (out.minPrice && out.maxPrice && out.minPrice > out.maxPrice) delete out.minPrice;
    return out;
  }
  function describe(c) {
    const ex = c.exclude || [], names = EXCLUDES.filter((e) => e[1].every((k) => ex.includes(k))).map((e) => e[2]);
    return [
      c.src === "court" ? "법원경매" : c.src === "onbid" ? "공매" : "", c.sido, c.area, c.type === "주택" ? "주거용 전체" : c.type,
      c.minPrice && c.maxPrice ? `최저가 ${won(c.minPrice)}~${won(c.maxPrice)}` : c.maxPrice ? `최저가 ${won(c.maxPrice)} 이하` : c.minPrice ? `최저가 ${won(c.minPrice)} 이상` : "",
      c.minFail && `유찰 ${c.minFail}회 이상`, c.maxDays != null && `${c.maxDays}일 안에 마감`,
      c.maxRatio && `감정가의 ${Math.round(c.maxRatio * 100)}% 이하`, c.underMarket && "최근 실거래 중앙값보다 최저가가 낮음",
      c.noHigh && "위험 신호 있는 물건 제외",
      ...new Set(names.filter((n) => n !== "대항력 임차인 제외" || !names.includes("임차인 제외"))),
    ].filter(Boolean);
  }

  function matches(it, cond, now) {
    if (daysLeft(it.end, now) < 0) return false;
    if (cond.src && (it.src || "onbid") !== cond.src) return false;
    if (cond.sido && !inSido(it, cond.sido)) return false;
    if (cond.area) {
      const has = `${it.sigungu} ${it.dong}`.split(" ");
      if (!cond.area.split(" ").every((p) => has.includes(p))) return false;
    }
    if (cond.type === "주택" ? !HOUSING.includes(it.type) : cond.type && it.type !== cond.type) return false;
    // 최저가 비공개(0) 물건은 가격 조건을 만족한다고 볼 수 없다
    if ((cond.maxPrice || cond.minPrice) && !it.min) return false;
    if (cond.maxPrice && it.min > cond.maxPrice) return false;
    if (cond.minPrice && it.min < cond.minPrice) return false;
    if (cond.minFail && it.fail < cond.minFail) return false;
    if (cond.maxDays != null && daysLeft(it.end, now) > cond.maxDays) return false;
    if (cond.maxRatio && !(ratio(it) !== null && ratio(it) <= cond.maxRatio)) return false;
    if (cond.underMarket && !(gap(it) > 0)) return false;
    if (cond.noHigh && riskLevel(it) === "high") return false;
    return !(cond.exclude || []).some((c) => it.flags.some((f) => f.code === c));
  }

  const SORTS = {
    end: { label: "마감 빠른순", fn: (a, b) => a.end.localeCompare(b.end) },
    ratio: { label: "감정가 대비 낮은순", fn: (a, b) => (ratio(a) ?? 9) - (ratio(b) ?? 9) },
    gap: { label: "시세와 차이 큰순", fn: (a, b) => (gap(b) ?? -Infinity) - (gap(a) ?? -Infinity) || 0 },
    price: { label: "최저가 낮은순", fn: (a, b) => (a.min || Infinity) - (b.min || Infinity) || 0 },
  };

  // ── 입찰 달력: 날짜는 모두 한국 날짜 문자열(YYYY-MM-DD) ──
  function today(now) { return new Date(now.getTime() + 9 * 3600e3).toISOString().slice(0, 10); }
  function shiftMonth(ym, n) {
    const [y, m] = ym.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
  }
  // 일요일부터 시작하는 주 단위 배열. 다른 달 칸은 null
  function monthWeeks(ym) {
    const [y, m] = ym.split("-").map(Number);
    const lead = new Date(Date.UTC(y, m - 1, 1)).getUTCDay(), days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const cells = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => `${ym}-${String(i + 1).padStart(2, "0")}`)];
    while (cells.length % 7) cells.push(null);
    return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
  }
  function groupByEnd(items) {
    const days = new Map();
    items.forEach((it) => { const d = it.end.slice(0, 10); if (days.has(d)) days.get(d).push(it); else days.set(d, [it]); });
    return days;
  }

  // ── 감시 임무: 지난번 확인한 상태와 비교 ──
  function checkMission(mission, items, now) {
    const seen = mission.seen || {};
    const hits = items.filter((it) => matches(it, mission.cond, now));
    const first = !mission.checkedAt;
    const events = [];
    for (const it of hits) {
      const before = seen[it.id];
      if (before === undefined) { if (!first) events.push({ kind: "new", id: it.id }); }
      else if (it.min && before && it.min < before) events.push({ kind: "drop", id: it.id, from: before, to: it.min });
    }
    // 이번 조건에서 빠진 물건의 기록도 남겨 두어야 다시 들어왔을 때 '새 물건'으로 오인하지 않는다
    const live = new Set(items.map((i) => i.id));
    const nextSeen = {};
    for (const [id, p] of Object.entries(seen)) if (live.has(id)) nextSeen[id] = p;
    hits.forEach((it) => { nextSeen[it.id] = it.min; });
    return { hits, events, seen: nextSeen };
  }

  // ── 입찰 상한: 목표 수익을 지키는 최대 입찰가 ──
  // 매도금액 - 매도비용 = 입찰가 + 취득세 + 대출이자 + 고정비 + 인수금액 + 목표수익
  function bidCeiling(p) {
    const n = (v) => (Number.isFinite(+v) ? +v : 0);
    const net = n(p.sale) * (1 - n(p.sellRate) / 100);
    const fixed = n(p.repair) + n(p.evict) + n(p.takeover) + n(p.etc);
    const perBid = 1 + n(p.taxRate) / 100 + (n(p.ltv) / 100) * (n(p.interest) / 100) * (n(p.months) / 12);
    const max = Math.max(0, Math.floor((net - fixed - n(p.profit)) / perBid / 10000) * 10000);
    const breakeven = Math.max(0, Math.floor((net - fixed) / perBid / 10000) * 10000);
    return {
      max, breakeven, fixed,
      profitAt: (bid) => Math.round(net - fixed - bid * perBid),
      tax: Math.round(max * n(p.taxRate) / 100),
      interest: Math.round(max * (perBid - 1 - n(p.taxRate) / 100)),
      cash: Math.round(max * (1 - n(p.ltv) / 100) + max * (perBid - 1) + fixed),
    };
  }

  // ── 권리 순서와 예상 배당 (법원경매) ──
  // 간이 계산이다. 세금의 법정기일, 임금, 가압류 안분은 반영하지 않는다.
  const BASE_RIGHTS = /근저당|저당|가압류|압류|담보가등기|경매개시/;
  const STAY_RIGHTS = /가처분|가등기|전세권|지상권|지역권|임차권/;
  function nextDay(d) { return new Date(Date.parse(d + "T00:00:00Z") + 864e5).toISOString().slice(0, 10); }
  function analyzeRights(rights, tenants) {
    const list = (rights || []).filter((r) => r.date).slice().sort((a, b) => a.date.localeCompare(b.date));
    const base = list.find((r) => BASE_RIGHTS.test(r.type)) || null;
    return {
      base,
      rights: list.map((r) => ({
        ...r, isBase: r === base,
        stays: !!base && r.date < base.date && STAY_RIGHTS.test(r.type) && !/담보가등기/.test(r.type),
      })),
      // 대항력은 전입 다음 날 0시에 생기므로 기준권리와 같은 날 전입했다면 늦은 것이다
      tenants: (tenants || []).map((t) => ({ ...t, senior: base && t.moveIn ? t.moveIn < base.date : null })),
    };
  }
  // 주택임대차보호법 시행령 제10조, 제11조와 개정 연혁. [시행일, 지역 단계별 [보증금 한도, 먼저 받는 돈](만원)]
  // 단계: 0 서울, 1 과밀억제권역 등, 2 광역시 등, 3 그 밖
  const SMALL = [
    ["2023-02-21", [[16500, 5500], [14500, 4800], [8500, 2800], [7500, 2500]], /세종|용인|화성|김포/, /안산|경기\S* 광주|파주|이천|평택/],
    ["2021-05-11", [[15000, 5000], [13000, 4300], [7000, 2300], [6000, 2000]], /세종|용인|화성|김포/, /안산|경기\S* 광주|파주|이천|평택/],
    ["2018-09-18", [[11000, 3700], [10000, 3400], [6000, 2000], [5000, 1700]], /세종|용인|화성/, /안산|김포|경기\S* 광주|파주/],
    ["2016-03-31", [[10000, 3400], [8000, 2700], [6000, 2000], [5000, 1700]], null, /세종|안산|용인|김포|경기\S* 광주/],
    ["2014-01-01", [[9500, 3200], [8000, 2700], [6000, 2000], [4500, 1500]], null, /안산|용인|김포|경기\S* 광주/],
  ];
  // 수도권정비계획법의 과밀억제권역. 인천, 남양주, 시흥은 일부 동네가 빠진다
  const CROWDED = /^경기\S* (의정부|구리|남양주|하남|고양|수원|성남|안양|부천|광명|과천|의왕|군포|시흥)|^인천/;
  function smallRule(it, date) {
    if (!it.sido) return null;
    const rule = SMALL.find((r) => !date || date >= r[0]), at = `${it.sido} ${it.sigungu || ""}`;
    if (!rule) return null;
    const county = /(^|\s)\S+군(\s|$)/.test(it.sigungu || "");
    const tier = /^서울/.test(at) ? 0 : (CROWDED.test(at) && !county) || rule[2]?.test(at) ? 1 : rule[3].test(at) || (/^(부산|대구|광주|대전|울산)/.test(at) && !county) ? 2 : 3;
    const [cap, first] = rule[1][tier];
    return { cap: cap * MAN, first: first * MAN, since: rule[0] };
  }
  function distribute(bid, it) {
    const a = analyzeRights(it.rights, it.tenants), cost = Math.min(bid, it.cost || 0);
    // 소액임차인은 확정일자가 없어도 일정액을 먼저 받는다. 기준은 가장 앞선 담보물권이 생긴 날의 시행령이다
    const lien = a.rights.find((r) => /근저당|저당|담보가등기|전세권/.test(r.type)), start = a.rights.find((r) => /경매개시/.test(r.type));
    const rule = HOUSING.includes(it.type) ? smallRule(it, lien?.date) : null;
    const firsts = a.tenants.map((t) => (rule && t.claim && t.moveIn && t.deposit && t.deposit <= rule.cap && (!start || nextDay(t.moveIn) <= start.date) ? Math.min(t.deposit, rule.first) : 0));
    const want = firsts.reduce((s, v) => s + v, 0), half = Math.floor((bid - cost) / 2), scale = want > half ? half / want : 1;
    const claims = [];
    a.rights.forEach((r) => { if (r.amount && !r.stays) claims.push({ who: r.holder, kind: r.type, claim: r.amount, at: /강제경매/.test(r.type) ? "9999" : r.date }); });
    a.tenants.forEach((t, i) => {
      if (t.claim && t.fixed && t.moveIn && t.deposit) {
        const power = nextDay(t.moveIn);
        const rest = t.deposit - Math.floor(firsts[i] * scale);
        if (rest > 0) claims.push({ who: t.name, kind: firsts[i] ? "남은 보증금" : "임차보증금", claim: rest, at: power > t.fixed ? power : t.fixed, tenant: i });
      }
    });
    claims.sort((x, y) => x.at.localeCompare(y.at));
    let left = bid - cost;
    const rows = [{ who: "법원", kind: "경매 비용", claim: it.cost || 0, paid: cost }];
    firsts.forEach((v, i) => { if (v) { const paid = Math.floor(v * scale); left -= paid; rows.push({ who: a.tenants[i].name, kind: "소액임차인 우선변제", claim: v, paid, tenant: i }); } });
    claims.forEach((c) => { const paid = Math.min(left, c.claim); left -= paid; rows.push({ ...c, paid }); });
    const got = (i) => rows.reduce((s, r) => s + (r.tenant === i ? r.paid : 0), 0);
    const takeover = a.tenants.reduce((s, t, i) => s + (t.senior ? Math.max(0, (t.deposit || 0) - got(i)) : 0), 0);
    return { rows, left, takeover, rule };
  }
  // 법원 물건은 권리와 임차인 자료로 위험 신호와 떠안을 금액을 채운다
  function enrich(it) {
    if (it.src !== "court" || !it.rights) return it;
    const a = analyzeRights(it.rights, it.tenants), flags = it.flags.slice();
    const add = (code, level, title, why, evidence) => flags.push({ code, level, title, why, evidence });
    it.take = distribute(it.min, it).takeover;
    a.tenants.forEach((t) => {
      const seen = `전입 ${t.moveIn || "미상"}, 말소기준 ${a.base?.date || "미상"}`;
      if (t.senior === null) add("tenant", "medium", "임차인 순서 확인 필요", "전입일이나 말소기준권리를 알 수 없어 보증금을 떠안는지 판단할 수 없습니다.", seen);
      else if (!t.senior) add("tenant", "medium", "나가야 할 임차인 있음", "보증금을 떠안을 가능성은 낮지만 이사 협의가 필요합니다.", seen);
      else if (!t.deposit) add("tenant_senior", "high", "보증금을 모르는 대항력 임차인", "낙찰자가 떠안을 금액을 알 수 없습니다. 금액을 확인하기 전에는 입찰을 보류하세요.", seen);
      else if (it.take) add("tenant_senior", "high", "보증금을 떠안을 수 있음", `최저가에 낙찰되면 약 ${won(it.take)}을 낙찰자가 더 내야 할 수 있습니다.`, seen);
      else add("tenant_senior", "medium", "대항력 있는 임차인", "간이 계산으로는 보증금을 모두 배당받지만, 배당이 줄면 낙찰자가 부족분을 떠안습니다.", seen);
    });
    a.rights.filter((r) => r.stays).forEach((r) => add("remain", "high", `사라지지 않는 권리: ${r.type}`, "말소기준권리보다 먼저 생겨 낙찰 뒤에도 남을 수 있습니다.", `${r.date} 접수`));
    it.flags = flags.sort((x, y) => (x.level !== "high") - (y.level !== "high"));
    return it;
  }

  // 이사 내보내기(명도)가 얼마나 어려울지. 알 수 있는 자료만으로 나눈 대략적인 단계다
  function eviction(it) {
    if (!it.bld) return null;
    if (it.src !== "court") return { level: 2, label: "확인 필요", why: "공매는 법원의 인도명령을 쓸 수 없어, 점유자가 나가지 않으면 소송이 필요할 수 있습니다." };
    if (!it.rights && !it.flags.some((f) => f.code === "lien")) return { level: 2, label: "확인 필요", why: "누가 살고 있는지 목록만으로는 알 수 없습니다. 현황조사서에서 점유자를 확인하세요." };
    const t = analyzeRights(it.rights, it.tenants).tenants;
    if (it.flags.some((f) => f.code === "lien")) return { level: 3, label: "어려움", why: "유치권을 주장하는 사람이 점유하고 있을 수 있습니다." };
    if (t.some((x) => x.senior !== false)) return { level: 3, label: "어려움", why: "보증금을 모두 받기 전에는 집을 비워 주지 않아도 되는 임차인이 있을 수 있습니다." };
    if (t.length) return { level: 2, label: "보통", why: "임차인이 있지만 새 주인에게 맞설 힘이 없어 보입니다. 인도명령을 신청할 수 있습니다." };
    return { level: 1, label: "쉬운 편", why: "신고된 임차인이 없습니다. 소유자가 살고 있는지는 현장에서 확인하세요." };
  }

  // 사용자가 붙여 넣은 등기부 글에서 권리를 뽑는다. 기기 안에서만 처리한다
  function parseRegistry(text) {
    const src = String(text || "").replace(/\s+/g, " ");
    const re = /(근저당권설정|저당권설정|전세권설정|지상권설정|주택임차권|임차권등기|담보가등기|소유권이전청구권가등기|가등기|가압류|강제경매개시결정|임의경매개시결정|압류|가처분)(?!\S*등기말소|\S*말소)/g;
    const names = { 근저당권설정: "근저당권", 저당권설정: "저당권", 전세권설정: "전세권", 지상권설정: "지상권", 임차권등기: "임차권", 소유권이전청구권가등기: "가등기" };
    const gone = new Set([...src.matchAll(/(\d+(?:-\d+)?)번\s*([가-힣]+?)(?:설정)?(?:등기)?\s*말소/g)].map((m) => `${m[1]}|${m[2].slice(0, 3)}`));
    const hits = [...src.matchAll(re)], out = [];
    hits.forEach((m, i) => {
      const part = src.slice(m.index, hits[i + 1]?.index ?? src.length).slice(0, 400);
      const d = part.match(/(\d{4})\s*[년.\-]\s*(\d{1,2})\s*[월.\-]\s*(\d{1,2})/);
      if (!d) return;
      const no = src.slice(Math.max(0, m.index - 12), m.index).match(/(\d+(?:-\d+)?)\s*(?:\(전\s*\d+\)\s*)?$/);
      const type = names[m[1]] || m[1];
      if (no && gone.has(`${no[1]}|${type.slice(0, 3)}`)) return;
      const won = part.match(/금\s*([\d,]+)\s*원/);
      out.push({ type, date: `${d[1]}-${d[2].padStart(2, "0")}-${d[3].padStart(2, "0")}`, holder: "", amount: won ? +won[1].replace(/,/g, "") : 0 });
    });
    return analyzeRights(out, []);
  }

  // ── 직접 입력 점검 (법원경매 물건용) ──
  function checkManual(f) {
    const flags = [], todo = [];
    const add = (level, title, why) => flags.push({ code: "manual", level, title, why, evidence: "직접 입력한 내용" });
    if (f.tenant === "yes") {
      if (f.moveIn && f.base) {
        if (f.moveIn < f.base) {
          const partial = f.claim !== "yes";
          add("high", "대항력 있는 임차인 가능성",
            partial ? "전입일이 말소기준권리보다 빠르고 배당요구가 확인되지 않았습니다. 보증금 전액을 떠안을 수 있습니다."
              : "전입일이 말소기준권리보다 빠릅니다. 배당요구를 했더라도 못 받은 보증금은 낙찰자가 떠안을 수 있습니다.");
        } else add("medium", "후순위 임차인으로 보임", "보증금 인수 가능성은 낮아 보이지만 점유와 인도 협의가 필요합니다. 전입세대확인서로 날짜를 다시 확인하세요.");
      } else {
        add("medium", "임차인 권리 순서를 판단할 수 없음", "전입일과 말소기준권리일이 모두 있어야 비교할 수 있습니다.");
        todo.push(f.moveIn ? "등기부등본에서 가장 빠른 (근)저당, 압류, 가압류, 경매개시결정 날짜 확인" : "매각물건명세서에서 임차인 전입일 확인");
      }
    } else if (f.tenant !== "no") todo.push("매각물건명세서와 전입세대확인서로 임차인 확인");
    const extra = {
      share: ["high", "지분 매각", "일부 지분만 사는 물건입니다. 단독 사용과 처분, 대출이 어렵습니다."],
      lien: ["high", "유치권 신고", "성립하면 공사대금 등을 부담할 수 있습니다. 점유 시점과 채권 근거를 확인하세요."],
      superficies: ["high", "법정지상권 가능성", "토지를 사도 그 위 건물 때문에 사용이 제한될 수 있습니다."],
      injunction: ["high", "선순위 가처분 또는 가등기", "낙찰 후 소유권을 잃을 수 있는 유형입니다. 전문가 확인 전에는 입찰을 보류하세요."],
      farm: ["medium", "농지취득자격증명 필요", "기한 안에 제출하지 못하면 매각이 불허되고 보증금을 잃을 수 있습니다."],
      resale: ["medium", "재매각", "앞선 낙찰자가 잔금을 내지 않은 물건입니다. 이유를 찾고 입찰보증금 비율을 확인하세요."],
    };
    (f.extra || []).forEach((k) => extra[k] && add(...extra[k]));
    flags.sort((a, b) => (a.level !== "high") - (b.level !== "high"));
    todo.push("등기부등본을 입찰 직전에 다시 발급해 새 권리가 생겼는지 확인", "관리사무소에서 체납 관리비 확인", "현장에서 점유 상태 확인");
    const takeover = f.tenant === "yes" && f.moveIn && f.base && f.moveIn < f.base ? (+f.deposit || 0) : 0;
    return { flags, todo, takeover };
  }

  return { smallRule, eviction, realPrice, analyzeRights, distribute, enrich, parseRegistry, SIDO_KEYS: Object.keys(SIDO), inSido, FILTERS, applyFilters, describe, validItem, won, signedWon, daysLeft, dday, ratio, gap, riskLevel, RISK_LABEL, parseMoney, parseQuery, matches, SORTS,
    today, shiftMonth, monthWeeks, groupByEnd, checkMission, bidCeiling, checkManual, HOUSING };
});
