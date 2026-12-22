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
