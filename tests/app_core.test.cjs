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
