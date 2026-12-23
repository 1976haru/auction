// 실행: node --test tests/app_core.test.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../docs/app/core.js");

const NOW = new Date("2026-12-22T10:00:00+09:00");
const base = {
  id: "a", sido: "경기도", sigungu: "수원시 영통구", dong: "매탄동", type: "아파트",
  appraisal: 420000000, min: 336000000, fail: 2, end: "2026-12-25T17:00", flags: [], market: { median: 415000000 },
};
const items = [base, { ...base, id: "b", sido: "서울특별시", sigungu: "관악구", dong: "봉천동", type: "빌라" }];
const parse = (t) => C.parseQuery(t, items);

test("금액 표기", () => {
  assert.equal(C.parseMoney("3억 5천만"), 350000000);
  assert.equal(C.parseMoney("3.5억"), 350000000);
  assert.equal(C.parseMoney("8,000만"), 80000000);
  assert.equal(C.parseMoney("8천만원"), 80000000);
  assert.equal(C.won(336000000), "3억 3,600만");
  assert.equal(C.won(99999999), "1억");
  assert.equal(C.won(0), "비공개");
});

test("문장을 조건으로", () => {
  const a = parse("수원 아파트 4억 이하 유찰 2회 이상 지분 제외").cond;
  assert.deepEqual([a.area, a.type, a.maxPrice, a.minFail, a.exclude], ["수원시", "아파트", 400000000, 2, ["share"]]);
  const b = parse("서울 빌라 2억에서 3억 5천만 7일 이내").cond;
  assert.deepEqual([b.sido, b.type, b.minPrice, b.maxPrice, b.maxDays], ["서울", "빌라", 200000000, 350000000, 7]);
  assert.equal(parse("경기도 감정가의 70% 이하").cond.maxRatio, 0.7);
  assert.equal(parse("시세보다 싼 오피스텔").cond.underMarket, true);
});

test("제외 문장이 찾기 조건으로 뒤집히지 않는다", () => {
  const c = parse("농지 제외하고 유치권이랑 지분 없는 물건").cond;
  assert.equal(c.type, undefined);
  assert.deepEqual([...c.exclude].sort(), ["farm", "lien", "share"]);
});

test("이해하지 못한 말은 숨기지 않고 돌려준다", () => {
  assert.match(parse("역세권 아파트").rest, /역세권/);
  assert.equal(parse("서울 아파트 찾아줘").rest, "");
});

test("조건 판정", () => {
  const ok = (it, t) => C.matches({ ...base, ...it }, parse(t).cond, NOW);
  assert.ok(ok({}, "경기 아파트 4억 이하"));
  assert.ok(!ok({ min: 0 }, "아파트 4억 이하"), "최저가 비공개는 가격 조건에 맞지 않음");
  assert.ok(!ok({ end: "2026-12-21T17:00" }, "아파트"), "마감된 물건 제외");
  assert.ok(!ok({ flags: [{ code: "share", level: "high" }] }, "지분 제외"));
  assert.ok(!ok({ market: null }, "시세보다 싼 아파트"), "시세를 모르면 싸다고 하지 않음");
  assert.ok(C.matches({ ...base, sido: "광주광역시" }, { sido: "광주" }, NOW));
  assert.ok(!C.matches({ ...base, sido: "경기도", sigungu: "광주시" }, { sido: "광주" }, NOW));
});

test("D-day 는 한국 날짜 기준", () => {
  assert.equal(C.dday("2026-12-22T17:00", NOW), "오늘 마감");
  assert.equal(C.dday("2026-12-23T01:00", new Date("2026-12-22T23:30:00+09:00")), "D-1");
  assert.equal(C.dday("2026-12-22T09:00", NOW), "마감");
});

test("임무는 첫 확인에 알림을 쏟지 않고, 이후 새 물건과 가격 인하만 알린다", () => {
  const m = { cond: { type: "아파트" }, seen: {} };
  const first = C.checkMission(m, [base], NOW);
  assert.equal(first.events.length, 0);
  const m2 = { ...m, seen: first.seen, checkedAt: 1 };
  const second = C.checkMission(m2, [{ ...base, min: 300000000 }, { ...base, id: "c" }], NOW);
  assert.deepEqual(second.events.map((e) => e.kind).sort(), ["drop", "new"]);
  assert.equal(C.checkMission({ ...m2, seen: second.seen }, [{ ...base, min: 300000000 }, { ...base, id: "c" }], NOW).events.length, 0);
});

test("입찰 상한가로 낙찰받으면 목표 수익이 남는다", () => {
  const p = { sale: 415000000, sellRate: 0.5, taxRate: 1.1, repair: 5000000, evict: 3000000, takeover: 0, profit: 30000000, ltv: 60, interest: 5, months: 6 };
  const r = C.bidCeiling(p);
  assert.ok(Math.abs(r.profitAt(r.max) - 30000000) < 20000);
  assert.ok(Math.abs(r.profitAt(r.breakeven)) < 20000);
  assert.equal(C.bidCeiling({ ...p, sale: 10000000 }).max, 0);
});

test("직접 입력 점검", () => {
  const early = C.checkManual({ tenant: "yes", moveIn: "2018-11-05", base: "2020-06-12", deposit: 90000000 });
  assert.equal(early.flags[0].level, "high");
  assert.equal(early.takeover, 90000000);
  assert.equal(C.checkManual({ tenant: "yes", moveIn: "2020-06-12", base: "2020-06-12", deposit: 1 }).takeover, 0);
  assert.equal(C.checkManual({ tenant: "yes", base: "2020-06-12" }).flags[0].title, "임차인 권리 순서를 판단할 수 없음");
});

test("입찰 달력", () => {
  assert.equal(C.today(new Date("2026-12-31T16:00:00Z")), "2027-01-01", "한국 날짜 기준");
  assert.equal(C.shiftMonth("2026-12", 1), "2027-01");
  assert.equal(C.shiftMonth("2027-01", -1), "2026-12");
  const w = C.monthWeeks("2026-12"); // 12월 1일은 화요일
  assert.deepEqual(w[0], [null, null, "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"]);
  assert.equal(w.flat().filter(Boolean).length, 31);
  assert.equal(C.monthWeeks("2028-02").flat().filter(Boolean).length, 29);
  assert.deepEqual([...C.groupByEnd([base, { ...base, id: "z", end: "2026-12-25T10:00" }]).values()].map((v) => v.length), [2]);
});

test("깨진 물건은 걸러 낸다", () => {
  const ok = { ...base, name: "아파트", unknowns: [] };
  assert.ok(C.validItem(ok));
  for (const bad of [null, {}, { ...ok, end: "" }, { ...ok, end: null }, { ...ok, flags: undefined }, { ...ok, dong: null }]) assert.ok(!C.validItem(bad));
});

test("선택 버튼은 문장보다 우선하고 빈 값은 조건을 푼다", () => {
  const c = parse("서울 아파트 4억 이하 지분 제외").cond, f = (s) => C.applyFilters(c, new URLSearchParams(s));
  assert.deepEqual([f("").sido, f("sido=경기").sido, f("sido=").sido], ["서울", "경기", undefined]);
  assert.equal(f("max=200000000").maxPrice, 200000000);
  assert.equal(f("max=abc").maxPrice, undefined);
  assert.equal(f("safe=1").noHigh, true);
  assert.deepEqual(C.describe(f("sido=경기&area=수원시 영통구")), ["경기", "수원시 영통구", "아파트", "최저가 4억 이하", "지분 제외"]);
  assert.ok(C.matches(base, { sido: "경기", area: "수원시 영통구" }, NOW));
  assert.ok(!C.matches({ ...base, sigungu: "수원시 권선구" }, { area: "수원시 영통구" }, NOW));
  assert.ok(C.SIDO_KEYS.length === 17 && C.SIDO_KEYS.every((k) => typeof C.inSido(base, k) === "boolean"));
  assert.deepEqual(C.describe(parse("임차인 제외").cond), ["임차인 제외"]);
});

const court = {
  ...base, id: "k", src: "court", name: "예시", unknowns: [], flags: [], min: 200000000, cost: 4000000,
  rights: [{ date: "2022-06-03", type: "근저당권", holder: "은행", amount: 60000000 }, { date: "2024-11-05", type: "강제경매개시결정", holder: "채권자", amount: 210000000 }],
  tenants: [{ name: "임차인 가", moveIn: "2021-08-17", fixed: "2021-08-17", deposit: 230000000, claim: true }],
};

test("권리 순서와 예상 배당", () => {
  const d = C.distribute(200000000, court);
  assert.deepEqual(d.rows.map((r) => [r.who, r.paid]), [["법원", 4000000], ["임차인 가", 196000000], ["은행", 0], ["채권자", 0]]);
  assert.equal(d.takeover, 34000000);
  assert.equal(C.distribute(300000000, court).takeover, 0);
  assert.equal(d.rows.reduce((s, r) => s + r.paid, 0) + d.left, 200000000);
  const noClaim = { ...court, tenants: [{ ...court.tenants[0], claim: false }] };
  assert.equal(C.distribute(900000000, noClaim).takeover, 230000000, "배당요구를 안 하면 전액 인수");
  const same = C.analyzeRights(court.rights, [{ moveIn: "2022-06-03" }]);
  assert.equal(same.tenants[0].senior, false, "같은 날 전입은 대항력이 늦다");
  const reg = C.analyzeRights([{ date: "2018-10-05", type: "가등기" }, { date: "2021-06-28", type: "근저당권" }], []);
  assert.deepEqual(reg.rights.map((r) => [r.stays, r.isBase]), [[true, false], [false, true]]);
});

test("떠안을 돈은 위험 신호와 시세 비교에 반영된다", () => {
  const it = C.enrich({ ...court, market: { median: 230000000 } });
  assert.equal(it.take, 34000000);
  assert.equal(C.riskLevel(it), "high");
  assert.ok(C.gap(it) < 0, "최저가는 시세보다 낮아도 실제로는 비싸다");
  assert.ok(C.matches(it, parse("법원경매").cond, NOW) && !C.matches(it, parse("공매").cond, NOW));
});

test("등기부 글 읽기", () => {
  const r = C.parseRegistry(`【 갑 구 】 3 소유권이전 2019년3월2일 제1234호 매매 4 가압류 2023년5월19일 제5555호 청구금액 금38,000,000원 채권자 예시카드
    5 압류 2024년1월3일 제10호 6 5번압류등기말소 2024년6월1일 제99호 해제
    【 을 구 】 1 근저당권설정 2020년9월1일 제7777호 설정계약 채권최고액 금420,000,000원 채무자 홍길동`);
  assert.deepEqual(r.rights.map((x) => [x.type, x.date, x.amount, x.isBase]), [["근저당권", "2020-09-01", 420000000, true], ["가압류", "2023-05-19", 38000000, false]]);
  assert.equal(C.parseRegistry("아무 글").rights.length, 0);
});

test("명도 난이도", () => {
  assert.equal(C.eviction({ ...court, bld: 50 }).level, 3);
  assert.equal(C.eviction({ ...court, bld: 50, tenants: [] }).level, 1);
  assert.equal(C.eviction({ ...court, bld: 50, tenants: [{ moveIn: "2023-01-01" }] }).level, 2);
  assert.equal(C.eviction({ ...court, bld: 0 }), null);
  assert.equal(C.eviction({ ...court, src: "onbid", bld: 50 }).level, 2);
});

test("소액임차인 우선변제", () => {
  const rule = (sido, sigungu, date) => { const r = C.smallRule({ sido, sigungu }, date); return r && [r.cap / 1e4, r.first / 1e4]; };
  assert.deepEqual(rule("서울특별시", "마포구", "2020-09-01"), [11000, 3700]);
  assert.deepEqual(rule("서울특별시", "마포구", "2023-02-21"), [16500, 5500]);
  assert.deepEqual(rule("경기도", "수원시 영통구"), [14500, 4800]);
  assert.deepEqual(rule("경기도", "용인시", "2017-01-01"), [6000, 2000]);
  assert.deepEqual(rule("경기도", "광주시"), [8500, 2800]);
  assert.deepEqual(rule("광주광역시", "광산구"), [8500, 2800]);
  assert.deepEqual(rule("인천광역시", "강화군"), [7500, 2500]);
  assert.deepEqual(rule("부산광역시", "기장군"), [7500, 2500]);
  assert.deepEqual(rule("세종특별자치시", ""), [14500, 4800]);
  assert.equal(rule("서울특별시", "마포구", "2012-01-01"), null);

  const it = { type: "아파트", sido: "서울특별시", sigungu: "마포구", cost: 0,
    rights: [{ date: "2020-09-01", type: "근저당권", holder: "은행", amount: 420000000 }, { date: "2025-01-08", type: "임의경매개시결정", holder: "은행" }],
    tenants: [{ name: "가", moveIn: "2022-02-25", fixed: "", deposit: 50000000, claim: true }] };
  assert.deepEqual(C.distribute(400000000, it).rows.slice(1).map((r) => [r.who, r.paid]), [["가", 37000000], ["은행", 363000000]], "확정일자가 없어도 먼저 받는다");
  assert.equal(C.distribute(40000000, it).rows[1].paid, 20000000, "낙찰가의 절반까지만");
  const late = { ...it, tenants: [{ ...it.tenants[0], moveIn: "2025-01-08" }] };
  assert.equal(C.distribute(400000000, late).rows.length, 2, "경매개시 뒤 전입은 제외");
  const d = C.distribute(500000000, { ...it, tenants: [{ ...it.tenants[0], fixed: "2022-02-25" }] });
  assert.equal(d.rows.reduce((s, r) => s + r.paid, 0) + d.left, 500000000);
  assert.equal(d.rows.filter((r) => r.tenant === 0).reduce((s, r) => s + r.paid, 0), 50000000);
});

test("목록만 받은 법원 물건은 권리 확인 전으로 표시", () => {
  const it = { src: "court", bld: 50, flags: [], unknowns: [] };
  assert.equal(C.riskLevel(C.enrich(it)), "unchecked");
  assert.equal(C.eviction(it).label, "확인 필요");
  assert.equal(C.riskLevel({ src: "onbid", flags: [] }), "none");
});

const NOW2 = new Date("2026-12-23T00:00:00+09:00");
const caseOf = (tenant, extra = {}) => ({ src: "court", type: "아파트", sido: "경기도", sigungu: "수원시", cost: 0, min: 4e8, flags: [], unknowns: [],
  rights: [{ date: "2020-09-01", type: "근저당권", amount: 24e7 }, { date: "2025-01-08", type: "임의경매개시결정", amount: 0 }],
  tenants: [{ name: "임차인", moveIn: "2020-05-29", fixed: "2020-05-29", deposit: 25e7, claim: true, ...tenant }], ...extra });

test("취득세율", () => {
  assert.equal(C.taxRate(6e8, "home").toFixed(2), "1.10");
  assert.equal(C.taxRate(7.5e8, "home").toFixed(2), "2.20");
  assert.equal(C.taxRate(9.1e8, "bighome").toFixed(2), "3.50");
  assert.equal(C.taxRate(1e8, "other"), 4.6);
  assert.equal(C.taxRate(1e8, "farm"), 3.4);
});

test("목표 수익률과 민감도", () => {
  const p = { sale: 8e8, rate: 10, taxKind: "home", sellRate: 0.5, ltv: 60, interest: 5, months: 6, repair: 5e6 };
  const r = C.bidCeiling(p), cost = 8e8 * 0.995 - r.profitAt(r.max), next = 8e8 * 0.995 - r.profitAt(r.max + 10000);
  assert.ok(r.profitAt(r.max) >= cost * 0.1 && r.profitAt(r.max + 10000) < next * 0.1);
  assert.equal(r.rate, C.taxRate(r.max, "home"));
  const t = C.sensitivity(p);
  assert.equal(t[0].cells[0].max, r.max);
  assert.ok(t[2].cells[2].max < t[1].cells[1].max && t[1].cells[1].max < r.max);
});

test("배당요구 종기와 판정", () => {
  const by = { claimBy: "2025-04-01" };
  assert.equal(C.judge(caseOf({ claimDate: "2025-03-01" }, by), 4e8, NOW2).state, "clear");
  const late = C.judge(caseOf({ claimDate: "2025-04-02" }, by), 4e8, NOW2);
  assert.deepEqual([late.state, late.takeover], ["take", 25e7]);
  assert.equal(C.judge(caseOf({ claim: null }), 4e8, NOW2).state, "unknown");
  assert.equal(C.judge(caseOf({ moveIn: "0201-02-24" }), 4e8, NOW2).state, "unknown");
  assert.equal(C.judge(caseOf({ moveIn: "" }), 4e8, NOW2).state, "unknown");
  assert.equal(C.judge({ ...caseOf({}), rights: undefined }, 4e8, NOW2).state, "unknown");
  assert.ok(C.analyzeRights(caseOf({}).rights, []).rights.every((r) => r.why));
});

test("명세서 글에서 주의할 말 찾기", () => {
  const r = C.scanNotice("유치권 신고 있으나 성립 여부는 알 수 없음. 법정지상권 없음. 대지권 미등기이며 위반건축물임. 미납 관리비 있음");
  assert.deepEqual(r.flags.map((f) => f.code), ["lien", "landright", "illegal", "fee"]);
  assert.deepEqual(r.none, ["법정지상권"]);
  assert.equal(C.scanNotice("").flags.length, 0);
});

test("등기부 앞뒤 비교와 표 저장", () => {
  const a = { type: "근저당권", date: "2020-09-01", amount: 1 }, b = { type: "가압류", date: "2023-05-19", amount: 2 };
  const d = C.diffRights([a], [a, a, b]);
  assert.deepEqual([d.added.length, d.removed.length], [2, 0]);
  assert.equal(C.toCsv([["a,b", 1, "=1+1", null]]), '"a,b",1,\'=1+1,');
});

test("위험 순위는 확인된 물건만", () => {
  const ok = { ...C.enrich(caseOf({})), id: "a" }, bad = { ...C.enrich(caseOf({ claim: false })), id: "b" }, raw = { ...caseOf({}), id: "c", rights: undefined };
  const r = C.rankRisk([bad, raw, ok], NOW2);
  assert.deepEqual([r.get("a"), r.get("b"), r.get("c")], [1, 2, null]);
});

test("통합특별시 주소는 광주와 전남으로 나뉜다", () => {
  const at = (sigungu) => ({ sido: "전남광주통합특별시", sigungu });
  assert.ok(C.inSido(at("북구"), "광주") && !C.inSido(at("북구"), "전남"));
  assert.ok(C.inSido(at("여수시"), "전남") && !C.inSido(at("여수시"), "광주"));
});

const STATS = { drop: { "수원지방법원": 0.3 }, sido: {
  전국: { 아파트: { tried: 1000, sold: 300, appraisal: 100, price: 84 }, 상가: { tried: 90, sold: 10, appraisal: 100, price: 40 } },
  경기도: { 아파트: { tried: 200, sold: 100, appraisal: 100, price: 90 }, 빌라: { tried: 30, sold: 5, appraisal: 100, price: 50 } } } };
const lot = (x = {}) => ({ id: "x", src: "court", name: "가", type: "아파트", sido: "경기도", sigungu: "수원시", org: "수원지방법원 1계", appraisal: 1e9, min: 7e8, fail: 1, end: "2027-01-20T10:00", flags: [], share: false, ...x });

test("예상 낙찰가는 통계가 충분할 때만", () => {
  const f = C.forecast(lot(), STATS);
  assert.deepEqual([f.mean, f.area, f.early, f.next.min, f.next.from], [9e8, "경기도", false, 49e7, "2027-02-17"]);
  assert.equal(C.forecast(lot({ sido: "제주특별자치도" }), STATS).area, "전국");
  assert.equal(C.forecast(lot({ type: "상가" }), STATS).few, true);
  assert.equal(C.forecast(lot({ min: 1e9, fail: 0 }), STATS).early, true);
  assert.equal(C.forecast(lot({ src: "onbid" }), STATS), null);
  assert.equal(C.forecast(lot(), null), null);
});

test("내 상한까지 남은 유찰 횟수", () => {
  assert.equal(C.roundsTo(lot(), 7e8, STATS), 0);
  assert.equal(C.roundsTo(lot(), 5e8, STATS), 1);
  assert.equal(C.roundsTo(lot(), 4.8e8, STATS), 2);
  assert.equal(C.roundsTo(lot({ fail: 0, org: "모르는법원 1계" }), 5e8, STATS), null);
});

test("후보 고르기는 뺀 이유를 함께 센다", () => {
  const high = [{ code: "lien", level: "high", title: "유치권" }];
  const r = C.shortlist([lot({ id: "a" }), lot({ id: "b", min: 5e8, fail: 2 }), lot({ id: "c", flags: high }), lot({ id: "d", share: true }), lot({ id: "e", min: 1e9, fail: 0 }), lot({ id: "f", end: "2026-12-24T10:00" })], STATS, NOW2);
  assert.deepEqual(r.picks.map((p) => p.id), ["a", "b"]); // b 는 평균보다 싼 값에도 유찰돼 뒤로 간다
  assert.equal(r.skipped.reduce((s, [, n]) => s + n, 0) + r.kept, 6);
  assert.ok(r.picks.every((p) => p.why.length));
});

test("관심 물건 변화", () => {
  const was = { a: C.trace(lot({ min: 1e9 })), b: C.trace(lot({ name: "나" })), c: C.trace(lot({ name: "다", end: "2026-12-20T10:00" })) };
  const by = new Map([["a", lot({ end: "2027-02-20T10:00" })]]);
  const r = C.follow(was, ["a", "b", "c"], by, { a: 7.5e8 }, NOW2);
  assert.deepEqual(r.events.map((e) => e.id + e.kind), ["adate", "adrop", "acap", "bvanished", "cended"]);
  assert.equal(C.follow(r.next, ["a", "b", "c"], by, { a: 7.5e8 }, NOW2).events.length, 0);
});

test("다음 할 일은 하나", () => {
  assert.equal(C.nextStep(lot(), { cap: 5e8, stats: STATS }, NOW2).key, "wait");
  assert.equal(C.nextStep(lot(), {}, NOW2).key, "registry");
  assert.equal(C.nextStep(lot({ end: "2026-12-28T10:00" }), {}, NOW2).key, "rights");
  assert.equal(C.nextStep(lot({ rights: [] }), {}, NOW2).key, "cap");
  assert.equal(C.nextStep(lot({ rights: [] }), { cap: 8e8 }, NOW2).key, "visit");
  assert.equal(C.nextStep(lot({ end: "2026-12-24T10:00" }), {}, NOW2).key, "check");
});

test("유찰 N회 이상을 남김없이 읽는다", () => {
  const p = C.parseQuery("아파트 유찰 1회 이상", []);
  assert.deepEqual([p.cond.minFail, p.rest], [1, ""]);
});

test("사건번호, 면적, 이름으로 찾기", () => {
  const all = [
    lot({ id: "a", mgmtNo: "2024타경118123", name: "대치동 316 은마아파트 1동", bld: 84.43 }),
    lot({ id: "b", mgmtNo: "2024타경118123 (2)", name: "반남면 신촌리 723", type: "토지", land: 400, bld: 0 }),
    lot({ id: "c", mgmtNo: "2025타경8123", name: "매탄동 1", bld: 59.9 }),
    lot({ id: "d", src: "onbid", mgmtNo: "2025-01234-001", name: "매탄동 2", bld: 0 })];
  const ids = (q) => { const p = C.parseQuery(q, all); return all.filter((i) => C.matches(i, p.cond, NOW2)).map((i) => i.id).join(""); };
  assert.equal(ids("2024타경118123"), "ab");
  assert.equal(ids("2024 타경 118123 (2) 찾아줘"), "b");
  assert.equal(ids("2024타경118123 (1)"), "a");
  assert.equal(ids("2024-118123"), "ab");
  assert.equal(ids("8123"), "c");
  assert.equal(ids("2025-01234-001"), "d");
  assert.equal(ids("2024타경999"), "");
  assert.equal(ids("전용 59 이상"), "abc");
  assert.equal(ids("전용 84"), "a");
  assert.equal(ids("20평 이하"), "c");
  assert.equal(ids("59~85㎡"), "ac");
  assert.equal(ids("토지 100평 이상"), "b");
  assert.equal(ids("은마아파트"), "a");
  assert.equal(ids("신촌리"), "b");
  const p = C.parseQuery("아파트 30평대 5억 이하 유찰 2회 이상", all);
  assert.deepEqual([p.cond.type, p.cond.maxPrice, p.cond.minFail, p.rest], ["아파트", 5e8, 2, ""]);
  assert.deepEqual([C.parseQuery("강남역", all).rest, C.parseQuery("강남역", all).labels], ["강남역", []]);
  assert.deepEqual(C.describe(C.parseQuery("전용 59 이상 신촌리", all).cond), ["면적 59㎡(18평) 이상", "이름에 신촌리"]);
});

test("예상 낙찰가는 산 사람이 없던 지난 회차 값을 넘지 않는다", () => {
  const f = C.forecast(lot({ min: 49e7, fail: 2 }), STATS);
  assert.deepEqual([f.capped, f.last, f.mean, f.avg], [true, 7e8, 7e8, 9e8]);
  assert.equal(C.forecast(lot({ min: 1e9, fail: 0 }), STATS).last, null);
  const odd = lot({ min: 1e9, fail: 2 });
  assert.match(C.forecast(odd, STATS).odd[0], /감정가 그대로/);
  assert.equal(C.shortlist([odd], STATS, NOW2).picks.length, 0);
});

test("예산을 넘는 예상가는 추천하지 않는다", () => {
  assert.equal(C.shortlist([lot()], STATS, NOW2, { budget: 8e8 }).picks.length, 0);
  assert.equal(C.shortlist([lot()], STATS, NOW2, { budget: 9e8 }).picks.length, 1);
});

test("땅을 찾는 말과 시 이름이 같은 이름의 면과 동으로 읽히지 않는다", () => {
  const all = [lot({ id: "a", type: "토지", sigungu: "구례군", dong: "토지면" }), lot({ id: "b", type: "토지", sigungu: "성남시", dong: "신흥동" }), lot({ id: "c", sigungu: "중원구", dong: "성남동" })];
  assert.deepEqual([C.parseQuery("토지", all).cond.area, C.parseQuery("토지면", all).cond.area], [undefined, "토지면"]);
  assert.deepEqual([C.parseQuery("성남 토지", all).cond.area, C.parseQuery("성남동", all).cond.area], ["성남시", "성남동"]);
  assert.equal(C.parseQuery("이번 주 마감 위험 낮은 물건", all).rest, "");
});

test("후보는 서로 다른 동네에서 먼저 고른다", () => {
  const r = C.shortlist([lot({ id: "a", dong: "가동" }), lot({ id: "b", dong: "가동" }), lot({ id: "c", dong: "나동", min: 71e7 })], STATS, NOW2, { limit: 2 });
  assert.deepEqual(r.picks.map((p) => p.id), ["a", "c"]);
});
