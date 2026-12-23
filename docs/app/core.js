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
    전남: ["전라남", "전남"], 전북: ["전라북", "전북"], 광주: ["광주"],
  };
  const TYPES = [
    ["아파트", "아파트"], ["오피스텔", "오피스텔"], ["빌라", "빌라"], ["다세대", "빌라"], ["연립", "빌라"],
    ["단독", "단독주택"], ["다가구", "단독주택"], ["주택", "주택"], ["상가", "상가"], ["공장", "공장/창고"],
    ["창고", "공장/창고"], ["토지", "토지"], ["땅", "토지"], ["임야", "토지"], ["농지", "토지"],
  ];
  const COMMON = new Set([...TYPES.map((t) => t[0]), "대지", "전용", "건물"]);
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

  const PYEONG = 3.305785;
  function areaLabel(c) {
    const f = (n) => `${Math.round(n)}㎡(${Math.round(n / PYEONG)}평)`;
    return c.minArea && c.maxArea ? `면적 ${f(c.minArea)}~${f(c.maxArea)}` : c.minArea ? `면적 ${f(c.minArea)} 이상` : `면적 ${f(c.maxArea)} 이하`;
  }
  // 물건번호까지 적으면 그 물건만, 숫자만 적으면 사건번호 뒷자리로 본다
  function sameNo(it, no) {
    const mine = (it.mgmtNo || "").replace(/\s/g, ""), [, base] = mine.match(/^(\d{4}타경\d+)/) || [];
    if (!base) return mine.includes(no);
    if (/^\d+$/.test(no)) return base.endsWith(`타경${+no}`);
    const want = no.replace(/^(\d{4})-0*(\d+)$/, "$1타경$2");
    return want === base || want === mine || want === `${mine}(1)`;
  }
  function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

  function parseQuery(text, items) {
    const raw = (text || "").trim();
    let q = raw;
    const cond = { exclude: [] };
    const labels = [];
    const add = (label) => { if (!labels.includes(label)) labels.push(label); };
    const eat = (s) => { q = q.replace(s, " "); };
    let m;

    // 사건번호와 관리번호. 금액이나 면적으로 읽히기 전에 먼저 떼어 낸다
    if ((m = q.match(/(\d{4})\s*타\s*경\s*(\d+)(?:\s*\(\s*(\d+)\s*\))?/))) cond.no = `${m[1]}타경${+m[2]}${m[3] ? `(${m[3]})` : ""}`;
    else if ((m = q.match(/\d{4,}(?:-\d{2,})+/)) || (m = q.match(/^\d{4,7}$/))) cond.no = m[0];
    if (cond.no) { add(`번호 ${cond.no}`); eat(m[0]); }

    const UNIT = "(㎡|m2|m²|제곱미터|평)", sqm = (n, unit) => Math.round(+n * (unit === "평" ? PYEONG : 1) * 10) / 10;
    const HEAD = "(?:(?:전용\\s*면적|전용|건물\\s*면적|토지\\s*면적|면적|넓이)(?:이|은|가)?\\s*)";
    if ((m = q.match(new RegExp(`${HEAD}?(\\d+(?:\\.\\d+)?)\\s*${UNIT}?\\s*(?:에서|부터|~|-)\\s*(\\d+(?:\\.\\d+)?)\\s*${UNIT}(?:\\s*(?:사이|까지))?`)))) {
      cond.minArea = sqm(m[1], m[2] || m[4]); cond.maxArea = sqm(m[3], m[4]);
    } else if ((m = q.match(new RegExp(`${HEAD}?(\\d+(?:\\.\\d+)?)\\s*${UNIT}\\s*(이상|넘는|초과|이하|미만|아래|까지|이내|대)?`)))
      || (m = q.match(new RegExp(`${HEAD}(\\d+(?:\\.\\d+)?)()\\s*(이상|넘는|초과|이하|미만|아래|까지|이내|대)?(?![\\d.,]*\\s*[억천만%])`)))) {
      const how = m[3] || "";
      if (!/이하|미만|아래|까지|이내/.test(how)) cond.minArea = sqm(m[1], m[2]);
      if (!/이상|넘는|초과/.test(how)) cond.maxArea = sqm(/이하|미만|아래|까지|이내/.test(how) ? +m[1] : +m[1] + (how === "대" ? 10 : 1), m[2]);
    }
    if (cond.minArea || cond.maxArea) { add(areaLabel(cond)); eat(m[0]); }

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

    m = q.match(new RegExp(`${MONEY}\\s*(?:에서|부터|~|-)\\s*${MONEY}`));
    if (m) {
      cond.minPrice = parseMoney(m[1]); cond.maxPrice = parseMoney(m[2]);
      add(`최저가 ${won(cond.minPrice)}~${won(cond.maxPrice)}`); eat(m[0]);
    } else if ((m = q.match(new RegExp(`${MONEY}\\s*(이상|넘는|초과)`)))) {
      cond.minPrice = parseMoney(m[1]); add(`최저가 ${won(cond.minPrice)} 이상`); eat(m[0]);
    } else if ((m = q.match(new RegExp(`${MONEY}\\s*(이하|미만|아래|안쪽|까지|이내|으로|로|짜리)?`)))) {
      cond.maxPrice = parseMoney(m[1]); add(`최저가 ${won(cond.maxPrice)} 이하`); eat(m[0]);
    }
    if ((m = q.match(/(\d+)\s*(?:번|회)\s*(?:이상)?\s*유찰|유찰\s*(\d+)\s*(?:번|회)(?:\s*이상)?/))) {
      cond.minFail = +(m[1] || m[2]); add(`유찰 ${cond.minFail}회 이상`); eat(m[0]);
    } else if (/유찰/.test(q)) { cond.minFail = 1; add("유찰 1회 이상"); eat(/유찰(된|한)?/); }
    if ((m = q.match(/(\d+)\s*일\s*(?:이내|안|내)/))) {
      cond.maxDays = +m[1]; add(`${m[1]}일 안에 마감`); eat(m[0]);
    } else if (/이번\s*주|임박|곧\s*마감/.test(q)) {
      cond.maxDays = 7; add("7일 안에 마감"); eat(/이번\s*주(\s*(안에\s*)?마감)?|(마감\s*)?임박(한)?|곧\s*마감/);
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
    // '성남'은 성남동보다 성남시로 읽는다. 그래서 시군구를 먼저 본다
    const names = (k) => new Set((items || []).flatMap((it) => (it[k] || "").split(" ")).filter((p) => p.length > 1)), long = (a, b) => b.length - a.length;
    const cities = names("sigungu"), parts = new Set([...[...cities].sort(long), ...[...names("dong")].sort(long)]);
    for (const p of parts) {
      let short = p.length > 2 ? p.replace(/(시|군|구|읍|면|동|리)$/, "") : p;
      if (COMMON.has(short)) short = p; // '토지'는 구례군 토지면이 아니라 땅을 찾는 말이다
      const re = new RegExp(`(^|\\s)(${escapeRe(p)}|${escapeRe(short)})(?=\\s|에|의|쪽|$)`);
      if (re.test(q)) { cond.area = p; add(p); eat(re); break; }
    }
    if (/법원\s*경매|법원/.test(q)) { cond.src = "court"; add("법원경매"); eat(/법원\s*(경매)?/); }
    else if (/공매|온비드/.test(q)) { cond.src = "onbid"; add("공매"); eat(/공매|온비드/); }
    for (const [word, type] of TYPES) {
      if (q.includes(word)) { cond.type = type; add(type === "주택" ? "주거용 전체" : type); eat(new RegExp(word + "들?")); break; }
    }

    let rest = q.replace(/찾아\s*(줘|주세요|봐)?|보여\s*(줘|주세요)?|알려\s*(줘|주세요)?|추천\s*(해\s*줘|해)?|물건|매물|경매|공매|싼|저렴한|괜찮은|좋은|중에서|중|에서|에|의|만|인|된|있는|나온|것|거|조건|으로|이하|좀|요/g, " ")
      .replace(/[,.?!~]/g, " ").replace(/\s+/g, " ").trim();
    // 남은 말이 물건 이름에 있으면 이름으로 찾는다 (단지, 건물, 리). 지역 이름은 이름 찾기로 돌리지 않는다
    const places = new Set([...parts].flatMap((p) => [p, p.replace(/(시|군|구|읍|면|동|리)$/, "")]));
    const words = rest.split(" ").filter((w) => /[가-힣A-Za-z]{2}/.test(w) && !places.has(w) && (items || []).some((it) => (it.name || "").includes(w)));
    if (words.length) {
      cond.words = words; words.forEach((w) => add(`이름에 ${w}`));
      rest = rest.split(" ").filter((w) => !words.includes(w)).join(" ");
    }
    return { raw, cond, labels, rest };
  }

  // 통합특별시로 적힌 주소도 광주와 전남으로 나눠 찾는다
  function sidoOf(it) {
    if (!it.sido.startsWith("전남광주")) return it.sido;
    return /^(동구|서구|남구|북구|광산구)/.test(it.sigungu || "") ? "광주광역시" : "전라남도";
  }
  function inSido(it, key) {
    return (SIDO_ALIASES[key] || [SIDO[key]]).some((n) => n && sidoOf(it).startsWith(n));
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
      c.no && `번호 ${c.no}`, c.src === "court" ? "법원경매" : c.src === "onbid" ? "공매" : "", c.sido, c.area, c.type === "주택" ? "주거용 전체" : c.type,
      c.minPrice && c.maxPrice ? `최저가 ${won(c.minPrice)}~${won(c.maxPrice)}` : c.maxPrice ? `최저가 ${won(c.maxPrice)} 이하` : c.minPrice ? `최저가 ${won(c.minPrice)} 이상` : "",
      (c.minArea || c.maxArea) && areaLabel(c), ...(c.words || []).map((w) => `이름에 ${w}`),
      c.minFail && `유찰 ${c.minFail}회 이상`, c.maxDays != null && `${c.maxDays}일 안에 마감`,
      c.maxRatio && `감정가의 ${Math.round(c.maxRatio * 100)}% 이하`, c.underMarket && "최근 실거래 중앙값보다 최저가가 낮음",
      c.noHigh && "위험 신호 있는 물건 제외",
      ...new Set(names.filter((n) => n !== "대항력 임차인 제외" || !names.includes("임차인 제외"))),
    ].filter(Boolean);
  }

  function matches(it, cond, now) {
    if (daysLeft(it.end, now) < 0) return false;
    if (cond.none || (cond.no && !sameNo(it, cond.no))) return false;
    if (cond.src && (it.src || "onbid") !== cond.src) return false;
    if (cond.words && !cond.words.every((w) => (it.name || "").includes(w))) return false;
    if (cond.minArea || cond.maxArea) {
      // 토지는 땅, 나머지는 건물 면적으로 본다. 면적을 모르는 물건은 뺀다
      const size = it.type === "토지" ? it.land : it.bld;
      if (!size || size < (cond.minArea || 0) || size > (cond.maxArea || Infinity)) return false;
    }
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

  // 취득세에 지방교육세와 농어촌특별세를 더한 비율(%). 지방세법 제11조, 제151조. 1주택자가 낙찰받는 경우만 다룬다
  function taxRate(price, kind) {
    if (kind === "farm") return 3.4;
    if (kind !== "home" && kind !== "bighome") return 4.6;
    const eok = price / EOK, base = eok <= 6 ? 1 : eok > 9 ? 3 : Math.round(((eok * 2) / 3 - 3) * 1e4) / 1e4;
    return base * 1.1 + (kind === "bighome" ? 0.2 : 0);
  }
  // ── 입찰 상한: 목표를 지키는 최대 입찰가 ──
  // 남는 돈 = 매도금액 - 매도비용 - (입찰가 + 취득세 + 대출이자 + 고정비 + 인수금액)
  // p.taxKind 가 있으면 취득세율을 입찰가에 맞춰 바꾸고, 없으면 p.taxRate 를 그대로 쓴다
  function bidCeiling(p) {
    const n = (v) => (Number.isFinite(+v) ? +v : 0);
    const net = n(p.sale) * (1 - n(p.sellRate) / 100);
    const fixed = n(p.repair) + n(p.evict) + n(p.takeover) + n(p.etc);
    const rate = (bid) => (p.taxKind ? taxRate(bid, p.taxKind) : n(p.taxRate));
    const loan = (n(p.ltv) / 100) * (n(p.interest) / 100) * (n(p.months) / 12);
    const cost = (bid) => bid * (1 + rate(bid) / 100 + loan) + fixed;
    const profitAt = (bid) => Math.round(net - cost(bid));
    // 입찰가가 오르면 남는 돈은 늘 줄어들므로 반씩 좁혀 찾는다
    const most = (ok) => {
      let lo = 0, hi = Math.max(0, Math.ceil(net / 10000));
      if (!ok(0)) return 0;
      while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (ok(mid * 10000)) lo = mid; else hi = mid - 1; }
      return lo * 10000;
    };
    const max = most((b) => net - cost(b) >= n(p.profit) && net - cost(b) >= (cost(b) * n(p.rate)) / 100);
    return {
      max, breakeven: most((b) => net - cost(b) >= 0), fixed, profitAt, rate: rate(max),
      tax: Math.round((max * rate(max)) / 100),
      interest: Math.round(max * loan),
      cash: Math.round(max * (1 - n(p.ltv) / 100) + cost(max) - max),
    };
  }
  // 예상이 빗나갔을 때 상한이 얼마나 내려가는지. 줄은 매도가 하락, 칸은 더 드는 돈
  function sensitivity(p, drops = [0, 5, 10], extras = [0, 1000 * MAN, 2000 * MAN]) {
    return drops.map((d) => ({ drop: d, cells: extras.map((x) => ({ extra: x, max: bidCeiling({ ...p, sale: p.sale * (1 - d / 100), etc: (+p.etc || 0) + x }).max })) }));
  }

  // ── 예상 낙찰가와 다음 기일 (법원경매) ──
  // 법원이 공개한 지난 1년 매각통계의 평균 비율만 쓴다. 매각이 적으면 전국 평균으로 바꾸고, 그것도 적으면 답하지 않는다
  const ENOUGH = 30;
  const plusDays = (iso, n) => new Date(Date.parse(iso.slice(0, 10) + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
  function dropRate(it, stats) {
    if (it.fail && it.min < it.appraisal) {
      const r = 1 - (it.min / it.appraisal) ** (1 / it.fail);
      if (r > 0.05 && r < 0.4) return Math.round(r * 100) / 100;
    }
    return stats?.drop?.[(it.org || "").split(" ")[0]] ?? null;
  }
  // 직전 회차 최저가 (어림값). 그 값에 산 사람이 없었으므로 예상 낙찰가는 이보다 높게 잡지 않는다
  function lastMin(it) {
    if (!it.fail || !it.min || it.min >= it.appraisal) return null;
    return Math.round((it.min / (it.min / it.appraisal) ** (1 / it.fail)) / 10000) * 10000;
  }
  const stuck = (it) => it.src === "court" && it.fail > 0 && it.min > 0 && it.min >= it.appraisal;
  function forecast(it, stats) {
    if (it.src !== "court" || !stats?.sido || !it.min || !it.appraisal) return null;
    const local = stats.sido[sidoOf(it)]?.[it.type], nation = stats.sido["전국"]?.[it.type];
    const row = local?.sold >= ENOUGH ? local : nation?.sold >= ENOUGH ? nation : null, drop = dropRate(it, stats);
    const next = drop === null ? null : { min: Math.round((it.min * (1 - drop)) / 1000) * 1000, drop, from: plusDays(it.end, 28), to: plusDays(it.end, 42) };
    if (!row) return { few: true, next };
    const rate = row.price / row.appraisal, avg = Math.round((it.appraisal * rate) / 10000) * 10000, last = lastMin(it);
    const capped = last !== null && avg > last, mean = capped ? last : avg;
    const odd = [stuck(it) && "유찰됐는데 최저가가 감정가 그대로임", it.share && "지분 매각", it.flags.some((f) => f.level === "high" && f.code !== "share") && "높은 위험 신호", it.fail >= 4 && !it.rights && "여러 번 유찰된 이유 미확인", it.type === "토지" && "토지는 값 차이가 큰 종류", it.type === "기타" && "여러 종류가 섞인 분류"].filter(Boolean);
    return { few: false, rate, mean, avg, last, capped, sold: row.sold, sellRate: row.sold / row.tried, area: row === local ? sidoOf(it) : "전국", early: it.min > mean, odd, next };
  }
  // 내 상한까지 내려오려면 몇 번 더 유찰돼야 하는지
  function roundsTo(it, cap, stats) {
    if (it.min <= cap) return 0;
    const drop = dropRate(it, stats);
    if (!drop || !(cap > 0)) return null;
    let n = 0, price = it.min;
    while (price > cap && n < 10) { price *= 1 - drop; n++; }
    return price > cap ? null : n;
  }

  // ── 비서: 후보 고르기. 뺀 물건도 이유별로 세어 보고한다 ──
  function shortlist(items, stats, now, { limit = 3, budget = 0 } = {}) {
    const out = {}, skip = (why) => { out[why] = (out[why] || 0) + 1; }, kept = [];
    for (const it of items) {
      if (daysLeft(it.end, now) < 2) { skip("준비할 시간이 이틀도 안 남음"); continue; }
      if (it.share) { skip("지분만 파는 물건"); continue; }
      const high = it.flags.find((f) => f.level === "high");
      if (high) { skip("높은 위험 신호"); continue; }
      // 아무도 사지 않은 데는 이유가 있다. 권리를 확인하기 전에는 싸다고 권하지 않는다
      if (it.src === "court" && !it.rights && it.fail >= 4) { skip("여러 번 유찰됐는데 이유를 아직 모름"); continue; }
      if (stuck(it)) { skip("유찰 횟수와 최저가가 맞지 않아 확인이 필요함"); continue; }
      const why = [], fc = forecast(it, stats), g = gap(it), r = ratio(it);
      let score = 0;
      if (g > 0) { why.push(`최근 실거래 중앙값보다 ${won(g)} 낮습니다.`); score += (30 * g) / it.market.median; }
      if (fc && !fc.few && !fc.odd.length) {
        if (fc.early) { skip("평균 낙찰가보다 최저가가 아직 높음"); continue; }
        if (budget && fc.mean > budget) { skip("최저가는 예산 안이지만 예상 낙찰가가 예산을 넘음"); continue; }
        // 평균보다 싼 값에도 팔리지 않았다면 사람들이 피한 물건일 수 있어 점수를 절반만 준다
        why.push(fc.capped ? `지난 회차 약 ${won(fc.last)}에 산 사람이 없어 그보다 낮게 팔릴 것으로 봅니다. 최저가는 ${won(it.min)}입니다.`
          : `${fc.area} ${it.type} 평균 낙찰가율로 보면 약 ${won(fc.mean)}인데 최저가는 ${won(it.min)}입니다.`);
        score += (fc.capped ? 10 : 20) * (1 - it.min / fc.mean);
      }
      if (r !== null && r < 1 && !why.length) { why.push(`감정가의 ${Math.round(r * 100)}%까지 내려왔습니다.`); score += 5 * (1 - r); }
      if (!it.flags.length) { why.push(it.src === "court" && !it.rights ? "목록에 위험 표시가 없습니다. 권리는 아직 확인 전입니다." : "찾은 위험 신호가 없습니다."); score += 4; }
      else score -= it.flags.length;
      kept.push({ id: it.id, why, score, spot: it.dong ? `${it.sido} ${it.sigungu} ${it.dong}` : it.id });
    }
    kept.sort((a, b) => b.score - a.score);
    // 같은 동네의 비슷한 물건만 늘어놓지 않는다. 다른 동네가 모자라면 그때 채운다
    const spot = new Set(), first = [], more = [];
    for (const k of kept) (spot.has(k.spot) ? more : first).push(k), spot.add(k.spot);
    return { picks: [...first, ...more].slice(0, limit), kept: kept.length, skipped: Object.entries(out).sort((a, b) => b[1] - a[1]) };
  }

  // ── 비서: 관심 물건 쫓아가기 ──
  const trace = (it) => ({ name: it.name, src: it.src, min: it.min, end: it.end, codes: it.flags.map((f) => f.code) });
  // before 는 지난번 기록 {id: trace}. 목록에서 사라진 물건도 이름을 들어 알린다
  function follow(before, ids, byId, caps, now) {
    const events = [], next = {};
    for (const id of ids) {
      const old = before[id], it = byId.get(id);
      if (!it) {
        if (!old) continue;
        next[id] = { ...old, gone: true };
        if (!old.gone) events.push({ id, name: old.name, kind: daysLeft(old.end, now) < 0 ? "ended" : "vanished" });
        continue;
      }
      next[id] = trace(it);
      if (!old) continue;
      const add = (kind, more) => events.push({ id, name: it.name, kind, ...more });
      if (old.gone) add("back");
      if (it.end !== old.end) add("date", { from: old.end, to: it.end });
      if (it.min !== old.min) add(it.min < old.min ? "drop" : "rise", { from: old.min, to: it.min });
      if (caps[id] && it.min <= caps[id] && old.min > caps[id]) add("cap", { to: it.min, cap: caps[id] });
      const fresh = it.flags.filter((f) => !(old.codes || []).includes(f.code));
      if (fresh.length) add("risk", { titles: fresh.map((f) => f.title) });
    }
    return { events, next };
  }
  // 지금 할 일 하나만 고른다. 서류 공개 시점은 법원경매정보 안내를 따른다 (명세서 1주 전, 현황조사서와 감정평가서 2주 전)
  function nextStep(it, { cap = 0, done = [], stats = null } = {}, now) {
    const d = daysLeft(it.end, now), court = it.src === "court", rounds = cap ? roundsTo(it, cap, stats) : 0;
    if (rounds) return { key: "wait", text: `지금은 기다리세요. ${rounds}번 더 유찰되면 내 상한 안으로 들어옵니다.` };
    if (d <= 1) return { key: "check", text: court ? "오늘 취하나 변경이 없는지 법원경매정보에서 다시 확인하세요." : "온비드에서 마감 시각과 보증금 계좌를 다시 확인하세요." };
    if (court && !it.rights) return d <= 7 ? { key: "rights", text: "매각물건명세서가 공개되는 때입니다. 권리와 임차인을 확인하세요." } : { key: "registry", text: "등기부를 열람해 말소기준권리부터 확인하세요. 명세서는 1주 전부터 볼 수 있습니다." };
    if (!cap) return { key: "cap", text: "넘지 말아야 할 입찰가를 정하고 저장하세요." };
    if (!done.includes(2)) return { key: "visit", text: "현장에 가서 누가 사는지, 관리비가 밀렸는지 확인하세요." };
    return { key: "ready", text: court ? "신분증, 도장, 입찰보증금을 준비하세요." : "인증서와 입찰보증금을 준비하세요." };
  }
  const docDates = (it) => ({ spec: plusDays(it.end, -7), survey: plusDays(it.end, -14) });

  // ── 권리 순서와 예상 배당 (법원경매) ──
  // 간이 계산이다. 세금의 법정기일, 임금, 가압류 안분은 반영하지 않는다.
  const BASE_RIGHTS = /근저당|저당|가압류|압류|담보가등기|경매개시/;
  const STAY_RIGHTS = /가처분|가등기|전세권|지상권|지역권|임차권/;
  function nextDay(d) { return new Date(Date.parse(d + "T00:00:00Z") + 864e5).toISOString().slice(0, 10); }
  const RIGHT_WHY = {
    base: "돈을 받으려는 권리 가운데 가장 먼저 접수돼 기준이 됩니다.",
    none: "기준이 되는 권리를 찾지 못해 판단할 수 없습니다.",
    gone: "기준보다 늦게 접수돼 낙찰 뒤 지워집니다.",
    suit: "기준보다 늦어 보통 지워집니다. 건물 철거나 토지 인도를 다투는 가처분은 남을 수 있어 내용을 확인하세요.",
    lease: "기준보다 먼저 접수됐습니다. 전세권자가 배당요구를 하지 않았다면 낙찰자가 떠안습니다.",
    stay: "기준보다 먼저 접수됐고 낙찰 대금으로 정리되지 않아 남습니다.",
  };
  // 배당요구 종기까지 요구해야 배당받는다. 했는지 모르거나 날짜가 맞지 않으면 null
  function claimState(t, claimBy) {
    if (t.claim !== true) return t.claim === false ? false : null;
    return t.claimDate && claimBy ? t.claimDate <= claimBy : true;
  }
  function analyzeRights(rights, tenants, claimBy) {
    const list = (rights || []).filter((r) => r.date).slice().sort((a, b) => a.date.localeCompare(b.date));
    const base = list.find((r) => BASE_RIGHTS.test(r.type)) || null;
    return {
      base,
      rights: list.map((r) => {
        const stays = !!base && r.date < base.date && STAY_RIGHTS.test(r.type) && !/담보가등기/.test(r.type);
        const why = !base ? "none" : r === base ? "base" : stays ? (/전세권/.test(r.type) ? "lease" : "stay") : /가처분/.test(r.type) ? "suit" : "gone";
        return { ...r, isBase: r === base, stays, why: RIGHT_WHY[why] };
      }),
      // 대항력은 전입 다음 날 0시에 생기므로 기준권리와 같은 날 전입했다면 늦은 것이다
      tenants: (tenants || []).map((t) => {
        const claims = claimState(t, claimBy), late = t.claim === true && claims === false;
        return { ...t, claims, late, senior: base && t.moveIn ? t.moveIn < base.date : null };
      }),
    };
  }
  // 떠안을 돈이 있는지에 대한 판정. 자료가 비거나 어긋나면 추측하지 않고 '확인 불가'로 둔다
  function judge(it, bid, now) {
    if (!it.rights) return { state: "unknown", missing: ["등기부의 권리와 임차인을 아직 넣지 않았습니다."], reasons: [], takeover: 0 };
    const a = analyzeRights(it.rights, it.tenants, it.claimBy), d = distribute(bid, it), missing = [], reasons = [], day = today(now || new Date());
    const odd = (v) => v && (v < "1960-01-01" || v > day);
    if (!a.base) missing.push("말소기준권리를 찾지 못했습니다.");
    a.rights.forEach((r) => { if (odd(r.date)) missing.push(`${r.type}의 접수일(${r.date})이 이상합니다. 원문을 확인하세요.`); if (r.stays) reasons.push(`${r.type}(${r.date})이 낙찰 뒤에도 남을 수 있습니다.`); });
    a.tenants.forEach((t) => {
      const who = t.name;
      if (!t.moveIn) missing.push(`${who}의 전입일이 없습니다.`);
      [["전입일", t.moveIn], ["확정일자", t.fixed], ["배당요구일", t.claimDate]].forEach(([k, v]) => { if (odd(v)) missing.push(`${who}의 ${k}(${v})가 이상합니다. 원문을 확인하세요.`); });
      if (t.late) reasons.push(`${who}의 배당요구(${t.claimDate})가 종기(${it.claimBy})보다 늦어 배당을 받지 못합니다.`);
      if (!t.senior) return;
      if (!t.deposit) missing.push(`${who}의 보증금을 모릅니다.`);
      if (t.claims === null) missing.push(`${who}이 배당요구를 했는지 모릅니다. 계산에서는 하지 않은 것으로 봤습니다.`);
      if (t.claims && !t.fixed) missing.push(`${who}의 확정일자가 없습니다. 없으면 순서대로 배당받지 못합니다.`);
    });
    if (d.takeover) reasons.push(`임차인이 받지 못한 보증금 약 ${won(d.takeover)}을 떠안을 수 있습니다.`);
    // 배당요구 여부만 모르는 경우의 금액은 최악을 가정한 값이라 확정으로 보지 않는다
    const sure = a.rights.some((r) => r.stays) || a.tenants.some((t) => t.senior && t.deposit && t.claims !== null && d.takeover);
    const state = missing.some((m) => /이상합니다|찾지 못/.test(m)) ? "unknown" : sure ? "take" : missing.length ? "unknown" : "clear";
    return { state, missing, reasons, takeover: d.takeover };
  }
  const JUDGE_LABEL = { take: "떠안을 것이 있음", clear: "계산으로는 떠안을 것이 없음", unknown: "확인 불가" };
  // 여러 물건을 위험이 낮은 순서로 세운다. 권리를 확인하지 않은 물건은 순위를 매기지 않는다
  function rankRisk(items, now) {
    const score = (it) => {
      if (it.src === "court" && judge(it, it.min, now).state === "unknown") return null;
      return it.flags.reduce((s, f) => s + (f.level === "high" ? 10 : 1), 0) + (it.min ? (20 * (it.take || 0)) / it.min : 0);
    };
    const rows = items.map((it) => ({ id: it.id, score: score(it) })), known = rows.filter((r) => r.score !== null).map((r) => r.score);
    return new Map(rows.map((r) => [r.id, r.score === null ? null : known.filter((s) => s < r.score).length + 1]));
  }
  // 매각물건명세서나 공고 글에서 주의할 말을 찾는다. '없음'이라고 적힌 것은 따로 돌려준다
  const NOTICE_WORDS = [
    ["lien", /유치권/, "high", "유치권", "공사대금 등을 이유로 점유를 주장할 수 있습니다. 성립하는지는 이 앱이 판단하지 않습니다."],
    ["superficies", /법정지상권/, "high", "법정지상권", "토지를 사도 그 위 건물 때문에 사용이 제한될 수 있습니다."],
    ["grave", /분묘/, "high", "분묘", "묘지가 있으면 토지 사용이 제한되고 이장이 어려울 수 있습니다."],
    ["senior", /(대항력|매수인\S* *인수|보증금\S* *인수|인수될 수|인수하여야)/, "high", "보증금이나 권리 인수", "낙찰자가 떠안을 수 있다는 표현입니다. 누구의 얼마인지 확인하세요."],
    ["leasereg", /임차권 ?등기/, "high", "임차권등기", "이사 나간 임차인도 순위를 지킵니다. 배당받지 못한 보증금이 남는지 확인하세요."],
    ["injunction", /(가처분|가등기)/, "high", "가처분 또는 가등기", "말소기준권리보다 빠르면 소유권을 잃을 수 있습니다. 접수일을 확인하세요."],
    ["share", /(지분 ?매각|공유 ?지분|지분 ?전부)/, "high", "지분 매각", "부동산 일부 지분만 사는 물건일 수 있습니다. 단독 사용과 대출이 어렵습니다."],
    ["landright", /(대지권 ?(?:미등기|없|이 없)|대지사용권)/, "high", "대지권 문제", "땅에 대한 권리 없이 건물만 살 수 있습니다. 감정가에 대지권이 들어 있는지 확인하세요."],
    ["notice", /예고등기/, "high", "예고등기", "소유권을 다투는 소송이 있을 수 있습니다."],
    ["illegal", /(위반 ?건축물|불법 ?건축|무단 ?증축)/, "medium", "위반건축물", "이행강제금과 원상복구 의무를 이어받을 수 있고 대출이 제한될 수 있습니다."],
    ["separate", /별도 ?등기/, "medium", "토지별도등기", "토지에 따로 걸린 권리가 낙찰 뒤 남는지 토지 등기부도 확인하세요."],
    ["extra", /제시 ?외/, "medium", "제시 외 건물", "감정에 없던 건물이 매각에 들어가는지 확인하세요."],
    ["fee", /(관리비\S* *(?:미납|체납|연체)|(?:미납|체납|연체)\S* *관리비)/, "medium", "밀린 관리비", "공용 부분은 낙찰자가 부담할 수 있습니다. 관리사무소에 금액을 확인하세요."],
    ["resale", /재매각/, "medium", "재매각", "앞선 낙찰자가 잔금을 내지 않았습니다. 이유와 입찰보증금 비율을 확인하세요."],
    ["special", /특별 ?매각 ?조건/, "medium", "특별매각조건", "보증금 비율이나 자격 같은 조건이 따로 있습니다. 원문을 읽어 보세요."],
    ["farm", /농지 ?취득 ?자격/, "medium", "농지취득자격증명", "기한 안에 내지 못하면 매각이 허가되지 않고 보증금을 잃을 수 있습니다."],
    ["preempt", /우선 ?매수/, "medium", "우선매수", "공유자나 임차인이 같은 가격으로 먼저 살 수 있습니다."],
  ];
  function scanNotice(text) {
    const src = String(text || "").replace(/\s+/g, " "), flags = [], none = [];
    NOTICE_WORDS.forEach(([code, re, level, title, why]) => {
      const hits = [...src.matchAll(new RegExp(re.source, "g"))].map((m) => {
        const after = src.slice(m.index + m[0].length, m.index + m[0].length + 24).split(/[.,;]|다 /)[0];
        const no = code !== "landright" && /(없음|없습니다|없다|해당 ?없)/.test(after) && !/알 수 ?없|불분명|여부/.test(after);
        return { no, near: `${src.slice(0, m.index).match(/\S*\s?\S*$/)[0].slice(-14)}${src.slice(m.index, m.index + m[0].length + 24)}`.trim() };
      });
      const bad = hits.find((h) => !h.no);
      if (bad) flags.push({ code, level, title, why, evidence: `“${bad.near}”` });
      else if (hits.length) none.push(title);
    });
    return { flags: flags.sort((x, y) => (x.level !== "high") - (y.level !== "high")), none };
  }
  // 두 번 열람한 등기부를 비교해 새로 생긴 권리와 없어진 권리를 찾는다
  function diffRights(before, after) {
    const key = (r) => `${r.type}|${r.date}|${r.amount}`, left = before.map(key), right = after.map(key);
    const minus = (a, b) => { const pool = b.slice(); return a.filter((k) => { const i = pool.indexOf(k); if (i >= 0) pool.splice(i, 1); return i < 0; }); };
    const pick = (list, keys) => keys.map((k) => list.find((r) => key(r) === k));
    return { added: pick(after, minus(right, left)), removed: pick(before, minus(left, right)) };
  }
  // 엑셀이 여는 표. 글자가 수식으로 실행되지 않게 막는다
  function toCsv(rows, sep = ",") {
    return rows.map((r) => r.map((v) => {
      let s = typeof v === "number" ? String(v) : String(v ?? "").replace(/[\t\r\n]+/g, " ");
      if (typeof v !== "number" && /^[=+\-@]/.test(s)) s = `'${s}`;
      return sep === "," && /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(sep)).join("\r\n");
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
    const rule = SMALL.find((r) => !date || date >= r[0]), at = `${sidoOf(it)} ${it.sigungu || ""}`;
    if (!rule) return null;
    const county = /(^|\s)\S+군(\s|$)/.test(it.sigungu || "");
    const tier = /^서울/.test(at) ? 0 : (CROWDED.test(at) && !county) || rule[2]?.test(at) ? 1 : rule[3].test(at) || (/^(부산|대구|광주|대전|울산)/.test(at) && !county) ? 2 : 3;
    const [cap, first] = rule[1][tier];
    return { cap: cap * MAN, first: first * MAN, since: rule[0] };
  }
  function distribute(bid, it) {
    const a = analyzeRights(it.rights, it.tenants, it.claimBy), cost = Math.min(bid, it.cost || 0);
    // 소액임차인은 확정일자가 없어도 일정액을 먼저 받는다. 기준은 가장 앞선 담보물권이 생긴 날의 시행령이다
    const lien = a.rights.find((r) => /근저당|저당|담보가등기|전세권/.test(r.type)), start = a.rights.find((r) => /경매개시/.test(r.type));
    const rule = HOUSING.includes(it.type) ? smallRule(it, lien?.date) : null;
    const firsts = a.tenants.map((t) => (rule && t.claims && t.moveIn && t.deposit && t.deposit <= rule.cap && (!start || nextDay(t.moveIn) <= start.date) ? Math.min(t.deposit, rule.first) : 0));
    const want = firsts.reduce((s, v) => s + v, 0), half = Math.floor((bid - cost) / 2), scale = want > half ? half / want : 1;
    const claims = [];
    a.rights.forEach((r) => { if (r.amount && !r.stays) claims.push({ who: r.holder, kind: r.type, claim: r.amount, at: /강제경매/.test(r.type) ? "9999" : r.date }); });
    a.tenants.forEach((t, i) => {
      if (t.claims && t.fixed && t.moveIn && t.deposit) {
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
    const a = analyzeRights(it.rights, it.tenants, it.claimBy), flags = it.flags.slice();
    const add = (code, level, title, why, evidence) => flags.push({ code, level, title, why, evidence });
    it.take = distribute(it.min, it).takeover;
    a.tenants.forEach((t) => {
      if (t.late) add("late", "high", "배당요구가 늦은 임차인", "배당요구 종기를 넘겨 배당을 받지 못합니다. 대항력이 있으면 보증금 전액이 낙찰자 몫이 됩니다.", `배당요구 ${t.claimDate}, 종기 ${it.claimBy}`);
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

  return { forecast, roundsTo, shortlist, follow, trace, nextStep, docDates, dropRate, smallRule, taxRate, sensitivity, judge, JUDGE_LABEL, rankRisk, scanNotice, diffRights, toCsv, eviction, realPrice, analyzeRights, distribute, enrich, parseRegistry, SIDO_KEYS: Object.keys(SIDO), inSido, FILTERS, applyFilters, describe, validItem, won, signedWon, daysLeft, dday, ratio, gap, riskLevel, RISK_LABEL, parseMoney, parseQuery, matches, SORTS,
    today, shiftMonth, monthWeeks, groupByEnd, checkMission, bidCeiling, checkManual, HOUSING };
});
