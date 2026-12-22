/* docs/app/app.js  화면. 로직은 core.js, 네이티브 기능(광고·알림)은 mobile/src/native.js */
"use strict";
(function () {
  const CFG = window.APP_CONFIG;
  const $ = (id) => document.getElementById(id);
  const view = $("view");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const now = () => new Date();
  const PAGE = 30;
  const S = { items: [], byId: new Map(), meta: null, find: { params: new URLSearchParams(), sort: "end", shown: PAGE } };

  // ── 기기 안 저장소 ──
  const store = {
    get(k, d) { try { const v = JSON.parse(localStorage.getItem("agent:" + k)); return v ?? d; } catch { return d; } },
    set(k, v) {
      try { localStorage.setItem("agent:" + k, JSON.stringify(v)); return true; }
      catch { toast("기기 저장공간이 부족해 저장하지 못했습니다."); return false; }
    },
  };
  const favs = () => store.get("favs", []);
  const missions = () => store.get("missions", []);

  let toastTimer;
  function toast(msg) {
    const t = $("toast");
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
  }

  // ── 데이터 ──
  const LAST = "agent-last-data"; // 앱에서 마지막으로 받은 목록. 인터넷이 끊겼을 때 설치 당시 자료보다 먼저 쓴다
  async function readData(r) {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const d = await r.json();
    if (d.schema !== 1 || !Array.isArray(d.items)) throw new Error("알 수 없는 데이터 형식");
    d.items = d.items.filter(Core.validItem); // 한 건이 깨져도 나머지는 보여 준다
    if (!d.items.length) throw new Error("볼 수 있는 물건 없음");
    return d;
  }
  const fetchData = (url) => fetch(url, { cache: "no-cache", signal: AbortSignal.timeout(15000) });
  async function fetchRemote() {
    const r = await fetchData(CFG.remoteDataUrl), copy = r.clone();
    const d = await readData(r);
    try { await (await caches.open(LAST)).put(CFG.remoteDataUrl, copy); } catch (e) { console.warn("cache", e); }
    return d;
  }
  async function readLast() {
    const r = await (await caches.open(LAST)).match(CFG.remoteDataUrl);
    if (!r) throw new Error("저장된 목록 없음");
    return readData(r);
  }
  let loadedAt = 0;
  async function loadData() {
    loadedAt = Date.now();
    const bundled = async () => readData(await fetchData(CFG.dataUrl));
    let data = null;
    for (const get of window.NativeApp ? [fetchRemote, readLast, bundled] : [bundled]) {
      try { data = await get(); break; } catch (e) { console.warn("data", String(e.message || e)); }
    }
    if (!data) return;
    if (data.mode === "sample") shiftSample(data);
    S.meta = data;
    S.items = data.items.filter((i) => Core.daysLeft(i.end, now()) >= 0);
    S.byId = new Map(S.items.map((i) => [i.id, i]));
    // 지난번보다 오래된 자료로 비교하면 다음에 이미 본 물건을 새 물건으로 알리게 된다
    if (data.generatedAt >= store.get("checkedData", "")) {
      runMissions();
      store.set("checkedData", data.generatedAt);
    }
  }
  // 예시 물건은 만든 날 기준 날짜라 오늘 기준으로 밀어 준다. 실데이터는 절대 손대지 않는다.
  function shiftSample(data) {
    const days = Math.floor((now() - new Date(data.generatedAt)) / 86400e3);
    if (days <= 0) return;
    const move = (iso) => {
      const d = new Date(iso + ":00Z"); d.setUTCDate(d.getUTCDate() + days);
      return d.toISOString().slice(0, 16);
    };
    data.items.forEach((i) => { i.start = move(i.start); i.end = move(i.end); });
  }
  function runMissions() {
    const list = missions();
    if (!list.length) return;
    list.forEach((m) => {
      const r = Core.checkMission(m, S.items, now());
      m.seen = r.seen; m.checkedAt = Date.now(); m.count = r.hits.length;
      const fresh = r.events.map((e) => ({ ...e, at: Date.now() }));
      const keep = (m.events || []).filter((e) => S.byId.has(e.id) && !fresh.some((f) => f.id === e.id));
      m.events = [...fresh, ...keep].slice(0, 30);
      if (fresh.length) m.unread = true;
    });
    store.set("missions", list);
  }

  // ── 조각 ──
  function riskHtml(it) {
    const lv = Core.riskLevel(it);
    const names = it.flags.slice(0, 2).map((f) => f.title).join(", ");
    const more = it.flags.length > 2 ? ` 외 ${it.flags.length - 2}` : "";
    return `<span class="risk ${lv}">${lv === "none" ? "발견된 위험 신호 없음, 직접 확인 필요" : `${Core.RISK_LABEL[lv]}: ${esc(names)}${more}`}</span>`;
  }
  // 사진이 없거나 내려받지 못하면 종류 그림으로 대신한다
  const ICONS = {
    아파트: '<path d="M7 21V4h10v17M4 21h16M10 8h1M13 8h1M10 12h1M13 12h1M10 16h1M13 16h1"/>',
    빌라: '<path d="M4 21V9l8-4 8 4v12zM4 15h16M8 12h2M14 12h2M8 18h2M14 18h2"/>',
    오피스텔: '<path d="M5 21V8h7v13M12 21V3h7v18M3 21h18M8 12h1M8 16h1M15 7h1M15 11h1M15 15h1"/>',
    단독주택: '<path d="M4 11l8-7 8 7v10H4zM10 21v-6h4v6"/>',
    상가: '<path d="M4 10l2-6h12l2 6M4 10v11h16V10zM4 10c0 3 4 3 4 0 0 3 4 3 4 0 0 3 4 3 4 0 0 3 4 3 4 0M10 21v-5h4v5"/>',
    "공장/창고": '<path d="M3 21V10l6 4v-4l6 4V4h5v17zM7 17h2M12 17h2"/>',
    토지: '<path d="M2 20l7-12 4 6 3-4 6 10zM17 5a1.5 1.5 0 1 0 .01 0"/>',
  };
  const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
  const noPic = (type) => `<span class="pic none">${svg(ICONS[type] || ICONS.단독주택)}<small>사진 없음</small></span>`;
  const picHtml = (it) => (it.thumb ? `<img class="pic" src="${esc(it.thumb)}" alt="" loading="lazy" data-type="${esc(it.type)}" />` : noPic(it.type));
  function itemHtml(it) {
    const r = Core.ratio(it), d = Core.daysLeft(it.end, now());
    return `<li><a class="item" href="#/item/${encodeURIComponent(it.id)}">${picHtml(it)}
      <span class="name">${esc(it.name)}</span><span class="due ${d <= 3 ? "soon" : ""}">${Core.dday(it.end, now())}</span>
      <span class="sub full">${esc([it.type, it.sido, it.sigungu, it.dong].filter(Boolean).join(" "))}</span>
      <span class="cost full num"><span class="price">${Core.won(it.min)}</span><span class="pct">${r === null ? "" : `감정가의 ${Math.round(r * 100)}%`}</span></span>
      <span class="full">${riskHtml(it)}</span></a></li>`;
  }
  const listHtml = (items) => `<ul class="list">${items.map(itemHtml).join("")}</ul>`;
  const askHtml = (q, label) => `<form class="ask" data-form="ask" role="search"><input name="q" type="search" value="${esc(q)}" placeholder="예: 경기 아파트 4억 이하 지분 제외" aria-label="원하는 물건을 말로 입력" enterkeyhint="search" autocomplete="off" /><button class="primary">${label}</button></form>`;
  const EXAMPLES = ["서울 빌라 3억 이하", "시세보다 싼 아파트", "이번 주 마감 위험 낮은 물건", "유찰 3회 이상 토지 농지 제외"];

  // ── 찾기 조건: 문장과 선택 버튼을 합친다. 모두 주소에 남아 뒤로 가기와 맡기기에 그대로 쓰인다 ──
  function criteria(params) {
    const q = params.get("q") || "", p = Core.parseQuery(q, S.items), keep = new URLSearchParams();
    ["q", ...Object.keys(Core.FILTERS)].forEach((k) => { if (params.has(k)) keep.set(k, params.get(k)); });
    const cond = Core.applyFilters(p.cond, params);
    return { q, cond, rest: p.rest, labels: Core.describe(cond), params: keep };
  }
  function query(params, patch = {}) {
    const n = new URLSearchParams(params);
    Object.entries(patch).forEach(([k, v]) => (v === null ? n.delete(k) : n.set(k, v)));
    return n.toString();
  }
  const missionQuery = (m) => m.query ?? query([], { q: m.raw });
  const count = (cond) => S.items.filter((i) => Core.matches(i, cond, now())).length;
  function areasOf(cond) {
    const rows = new Map(), base = { ...cond, area: undefined };
    S.items.forEach((i) => { if (i.sigungu && Core.matches(i, base, now())) rows.set(i.sigungu, (rows.get(i.sigungu) || 0) + 1); });
    return [...rows].sort((a, b) => a[0].localeCompare(b[0], "ko"));
  }
  const TYPES = ["아파트", "빌라", "오피스텔", "단독주택", "상가", "토지", "공장/창고"];
  function filterHtml(c) {
    const pick = (name, label, value, options) => {
      const list = value && !options.some(([v]) => String(v) === String(value)) ? [...options, [value, Core.describe({ [Core.FILTERS[name]]: value })[0]]] : options;
      return `<select class="chip ${value ? "on" : ""}" name="${name}" data-filter aria-label="${label}"><option value="">${label}</option>${list.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(value ?? "") ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>`;
    };
    const d = c.cond, same = (v) => [v, v];
    return `<div class="chips" role="group" aria-label="조건 선택">
      ${pick("sido", "지역", d.sido, Core.SIDO_KEYS.map(same))}
      ${d.sido || d.area ? pick("area", "시군구", d.area, areasOf(d).map(([a]) => same(a))) : ""}
      ${pick("type", "종류", d.type, [["주택", "주거용 전체"], ...TYPES.map(same)])}
      ${pick("max", "가격", d.maxPrice, [0.5, 1, 2, 3, 5, 10].map((e) => [e * 1e8, `${Core.won(e * 1e8)} 이하`]))}
      ${pick("fail", "유찰", d.minFail, [1, 2, 3].map((n) => [n, `${n}회 이상`]))}
      ${pick("days", "마감", d.maxDays, [3, 7, 14, 30].map((n) => [n, `${n}일 안`]))}
      ${pick("safe", "위험", d.noHigh ? "1" : "", [["1", "위험 신호 제외"]])}</div>`;
  }
  function viewSwitch(on, params) {
    const s = query(params);
    return `<div class="switch" role="group" aria-label="보는 방식">${[["find", "목록"], ["map", "지도"], ["calendar", "달력"]].map(([k, t]) => `<a href="#/${k}?${esc(s || "q=")}" ${k === on ? 'aria-current="true"' : ""}>${t}</a>`).join("")}</div>`;
  }
  // 실제 위치 관계를 본떠 놓은 시도 배치 [열, 행]
  const SIDO_AT = {
    인천: [1, 1], 서울: [2, 1], 경기: [3, 1], 강원: [4, 1], 충남: [1, 2], 세종: [2, 2], 충북: [3, 2], 경북: [4, 2],
    전북: [1, 3], 대전: [2, 3], 대구: [3, 3], 울산: [4, 3], 전남: [1, 4], 광주: [2, 4], 경남: [3, 4], 부산: [4, 4], 제주: [1, 5],
  };

  // ── 화면 ──
  const views = {
    home() {
      const soon = S.items.slice().sort(Core.SORTS.end.fn).slice(0, 5);
      const ms = missions(), news = ms.filter((m) => m.unread);
      const fav = favs().map((id) => S.byId.get(id)).filter(Boolean).sort(Core.SORTS.end.fn);
      return `<h1>어떤 물건을 찾고 있나요?</h1>
        <p class="sub">${updatedText()}</p>
        ${askHtml("", "찾기")}
        <div class="chips">${EXAMPLES.map((e) => `<a class="btn chip" href="#/find?q=${encodeURIComponent(e)}">${esc(e)}</a>`).join("")}</div>
        <nav class="kinds" aria-label="종류별로 찾기">${TYPES.map((t) => `<a href="#/find?${esc(query([], { type: t }))}">${svg(ICONS[t])}${t}</a>`).join("")}<a href="#/map?q=">${svg('<path d="M12 21s-7-6-7-11a7 7 0 0 1 14 0c0 5-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>')}지도</a></nav>
        <h2>맡긴 일 보고</h2>
        ${ms.length
          ? (news.length ? news.map(reportHtml).join("") : `<div class="report"><p>맡긴 조건 ${ms.length}개를 확인했습니다. 새로 나온 물건이나 가격 인하는 없습니다.</p><a href="#/missions">맡긴 일 보기</a></div>`)
          : `<div class="report"><p>찾은 조건을 맡겨 두면 앱을 열 때마다 새 물건과 가격 인하를 골라 알려 드립니다.</p><a class="btn" href="#/find">조건 만들기</a></div>`}
        ${fav.length ? `<h2>관심 물건</h2>${listHtml(fav.slice(0, 5))}` : ""}
        <div class="row between head"><h2>곧 마감되는 물건</h2><a class="btn text" href="#/calendar">입찰 달력</a></div>${soon.length ? listHtml(soon) : `<p class="empty">입찰 중이거나 예정인 물건이 없습니다.</p>`}`;
    },

    find(params) {
      const f = S.find;
      if ([...params.keys()].length) {
        if (query(params) !== query(f.params)) f.shown = PAGE;
        f.params = params;
      }
      const c = criteria(f.params);
      const hits = S.items.filter((i) => Core.matches(i, c.cond, now())).sort(Core.SORTS[f.sort].fn);
      return `<h1>물건 찾기</h1>${askHtml(c.q, "찾기")}${filterHtml(c)}
        ${c.q ? `<div class="understood">${c.labels.length ? `이렇게 찾았습니다. ${c.labels.map((l) => `<span class="tag">${esc(l)}</span>`).join("")}` : "조건으로 바꿀 수 있는 말을 찾지 못해 전체 물건을 보여 드립니다."}
          ${c.rest ? `<div class="sub">반영하지 못한 말: ${esc(c.rest)}</div>` : ""}</div>` : ""}
        ${viewSwitch("find", f.params)}
        <div class="row between"><p class="sub num count">물건 ${hits.length.toLocaleString()}건</p>
          <select class="plain" data-sort aria-label="정렬">${Object.entries(Core.SORTS).map(([k, s]) => `<option value="${k}" ${k === f.sort ? "selected" : ""}>${s.label}</option>`).join("")}</select></div>
        ${c.labels.length ? `<div class="row tools"><button data-act="mission-add">이 조건 맡기기</button><a class="btn text" href="#/find?q=">조건 지우기</a></div>` : ""}
        ${hits.length ? listHtml(hits.slice(0, f.shown)) : `<div class="panel"><p>조건에 맞는 물건이 지금은 없습니다. 조건을 맡겨 두면 나올 때 알려 드립니다.</p></div>`}
        ${hits.length > f.shown ? `<p><button class="wide" data-act="more">더 보기 (${(hits.length - f.shown).toLocaleString()}건 남음)</button></p>` : ""}`;
    },

    map(params) {
      const c = criteria(params), wide = { ...c.cond, sido: undefined, area: undefined }, sel = c.cond.sido;
      const counts = Object.fromEntries(Core.SIDO_KEYS.map((k) => [k, count({ ...wide, sido: k })]));
      const top = Math.max(1, ...Object.values(counts)), areas = sel ? areasOf(c.cond) : [];
      return `<h1>지도에서 찾기</h1><p class="sub">지역을 누르면 시군구별 물건 수가 나옵니다. 위치를 단순하게 옮긴 지도입니다.</p>
        ${filterHtml(c)}${viewSwitch("map", c.params)}
        <div class="kmap num">${Object.entries(SIDO_AT).map(([k, [x, y]]) => {
          const n = counts[k], lv = n ? Math.ceil((n / top) * 3) : 0;
          return `<a class="c${x} r${y} lv${lv}" href="#/map?${esc(query(c.params, { sido: k, area: "" }))}" aria-label="${k} ${n}건" ${k === sel ? 'aria-current="true"' : ""}>${k}<b>${n.toLocaleString()}</b></a>`;
        }).join("")}</div>
        ${sel ? `<h2>${esc(sel)} ${counts[sel].toLocaleString()}건</h2>${areas.length ? `<ul class="list areas">${[["전체", counts[sel], ""], ...areas.map(([a, n]) => [a, n, a])].map(([t, n, v]) => `<li><a href="#/find?${esc(query(c.params, { sido: sel, area: v }))}"><span>${esc(t)}</span><span class="num">${n.toLocaleString()}건</span></a></li>`).join("")}</ul>` : `<p class="empty">이 지역에는 조건에 맞는 물건이 없습니다.</p>`}` : ""}`;
    },

    calendar(params) {
      const c = criteria(params), onlyFav = params.get("fav") === "1", day0 = Core.today(now()), fav = favs();
      const days = Core.groupByEnd(S.items.filter((i) => Core.matches(i, c.cond, now()) && (!onlyFav || fav.includes(i.id))));
      const dates = [...days.keys()].sort();
      const sel = /^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(params.get("d") || "") ? params.get("d") : dates[0] || day0;
      const ym = sel.slice(0, 7), list = (days.get(sel) || []).slice().sort(Core.SORTS.end.fn);
      const link = (d, f = onlyFav) => `#/calendar?${query(c.params, { ...(f && { fav: "1" }), ...(d && { d }) }) || "q="}`;
      const monthLink = (n) => { const m = Core.shiftMonth(ym, n); return link(dates.find((d) => d.startsWith(m)) || `${m}-01`); };
      const label = (d) => `${+d.slice(5, 7)}월 ${+d.slice(8)}일`;
      return `<h1>입찰 달력</h1><p class="sub">입찰이 마감되는 날에 물건 수를 표시합니다.</p>
        ${filterHtml(c)}${viewSwitch("calendar", c.params)}
        <div class="chips"><a class="btn chip" href="${esc(link("", false))}" ${onlyFav ? "" : 'aria-current="true"'}>${c.labels.length ? "조건에 맞는 물건" : "전체 물건"}</a><a class="btn chip" href="${esc(link("", true))}" ${onlyFav ? 'aria-current="true"' : ""}>관심 물건만</a></div>
        <div class="row between"><a class="btn text" href="${esc(monthLink(-1))}">이전 달</a><b class="num">${ym.slice(0, 4)}년 ${+ym.slice(5)}월</b><a class="btn text" href="${esc(monthLink(1))}">다음 달</a></div>
        <table class="cal num"><thead><tr>${[..."일월화수목금토"].map((w) => `<th scope="col">${w}</th>`).join("")}</tr></thead><tbody>
        ${Core.monthWeeks(ym).map((w) => `<tr>${w.map((d) => {
          if (!d) return "<td></td>";
          const n = days.get(d)?.length || 0, cls = d === day0 ? "today" : "";
          return `<td>${n ? `<a class="${cls}" href="${esc(link(d))}" aria-label="${label(d)}, ${n}건 마감" ${d === sel ? 'aria-current="date"' : ""}>${+d.slice(8)}<span>${n > 999 ? "999+" : n}</span></a>` : `<span class="off ${cls}">${+d.slice(8)}</span>`}</td>`;
        }).join("")}</tr>`).join("")}</tbody></table>
        <h2>${label(sel)} 마감 ${list.length.toLocaleString()}건</h2>
        ${list.length ? listHtml(list.slice(0, PAGE)) : `<p class="empty">${onlyFav && !days.size ? "마감을 기다리는 관심 물건이 없습니다. 물건 화면에서 관심 저장을 눌러 주세요." : "이날 마감되는 물건이 없습니다."}</p>`}
        ${list.length > PAGE ? `<p class="note">마감이 빠른 ${PAGE}건만 보여 드립니다. 찾기에서 조건을 좁혀 보세요.</p>` : ""}`;
    },

    missions() {
      const ms = missions();
      return `<h1>맡긴 일</h1><p class="sub">앱을 열 때마다 최신 물건과 지난번 상태를 비교합니다. 조건은 이 기기에만 저장됩니다.</p>
        ${ms.length ? ms.map(reportHtml).join("") : `<div class="panel"><p>아직 맡긴 조건이 없습니다. 찾기에서 조건을 만든 뒤 ‘이 조건 맡기기’를 누르세요.</p><a class="btn primary" href="#/find">조건 만들기</a></div>`}`;
    },

    item(_, id) {
      const it = S.byId.get(id);
      if (!it) return `<h1>볼 수 없는 물건입니다</h1><p>입찰이 끝났거나 목록에서 빠진 물건입니다.</p><a class="btn" href="#/find">다른 물건 찾기</a>`;
      const r = Core.ratio(it), g = Core.gap(it), fav = favs().includes(it.id), lv = Core.riskLevel(it);
      const place = [it.sido, it.sigungu, it.dong].filter(Boolean).join(" ");
      return `${it.thumb ? `<img class="hero-photo" src="${esc(it.thumb)}" alt="물건 사진" loading="lazy" />` : ""}
        <p class="sub">${esc([it.kind, it.usage || it.type].filter(Boolean).join(", "))}</p>
        <h1>${esc(it.name)}</h1>
        <p class="sub">${esc(place)} <a href="https://map.kakao.com/link/search/${encodeURIComponent(place)}" target="_blank" rel="noopener noreferrer">카카오맵에서 동네 보기</a></p>
        <p class="big num">${Core.won(it.min)}</p>
        <p class="sub num">최저입찰가${r === null ? "" : `, 감정가의 ${Math.round(r * 100)}%`}. ${Core.dday(it.end, now())}</p>
        <div class="actions"><button data-act="fav" data-v="${esc(it.id)}" aria-pressed="${fav}">${fav ? "관심 해제" : "관심 저장"}</button>
          <a class="btn primary" href="#/calc?item=${encodeURIComponent(it.id)}">입찰 상한 계산</a></div>
        <h2>먼저 확인할 위험 ${it.flags.length || ""}</h2>
        ${it.flags.length ? `<ul class="list">${it.flags.map(flagHtml).join("")}</ul>` : `<div class="panel"><p>제공된 정보에서는 위험 신호를 찾지 못했습니다. 안전하다는 뜻은 아니며 아래 항목은 직접 확인해야 합니다.</p></div>`}
        ${it.unknowns.length ? `<h2>아직 모르는 것</h2><div class="panel"><ul class="todo">${it.unknowns.map((u) => `<li>${esc(u)}</li>`).join("")}</ul></div>` : ""}
        <h2>시세 비교</h2><div class="panel">${it.market ? `<dl class="facts num">
            <dt>최근 ${it.market.months}개월 실거래 중앙값</dt><dd>${Core.won(it.market.median)}</dd>
            <dt>거래 범위</dt><dd>${Core.won(it.market.low)} ~ ${Core.won(it.market.high)}</dd>
            <dt>최저가와 차이</dt><dd>${g === null ? "알 수 없음" : Core.signedWon(g)}</dd></dl>
            <p class="note">같은 동에서 면적이 비슷한 거래 ${it.market.count}건 기준이며 단지, 층, 상태 차이는 반영하지 않았습니다.</p>`
          : `<p>${it.share ? "지분 물건이라 전체 시세와 비교하지 않습니다." : "비교할 만한 최근 실거래가 충분하지 않습니다. 주변 중개업소에서 시세를 확인하세요."}</p>`}</div>
        <h2>기본 정보</h2><div class="panel"><dl class="facts num">
          <dt>감정가</dt><dd>${Core.won(it.appraisal)}</dd><dt>유찰</dt><dd>${it.fail}회</dd>
          <dt>입찰 기간</dt><dd>${fmtDt(it.start)}<br />~ ${fmtDt(it.end)}</dd>
          ${it.bld ? `<dt>건물 면적</dt><dd>${area(it.bld)}</dd>` : ""}${it.land ? `<dt>토지 면적</dt><dd>${area(it.land)}</dd>` : ""}
          <dt>공고 기관</dt><dd>${esc(it.org) || "미기재"}</dd><dt>물건관리번호</dt><dd>${esc(it.mgmtNo)}</dd></dl></div>
        <div class="actions"><button data-act="copy" data-v="${esc(it.mgmtNo)}">관리번호 복사</button>
          <a class="btn" href="https://www.onbid.co.kr" target="_blank" rel="noopener noreferrer">온비드에서 확인</a></div>
        <p class="note">${lv === "high" ? "위험 신호가 있는 물건입니다. 입찰 전에 법률 전문가와 상의하세요. " : ""}이 화면은 공개 자료를 정리한 참고 정보이며 법률 자문이나 투자 권유가 아닙니다. 입찰 조건은 온비드 원문이 우선합니다.</p>`;
    },

    calc(params) {
      const tab = params.get("tab") === "court" ? "court" : "bid";
      const head = `<h1>${tab === "bid" ? "입찰 상한 계산" : "법원경매 물건 점검"}</h1>
        <div class="chips"><a class="btn chip" href="#/calc" ${tab === "bid" ? 'aria-current="true"' : ""}>입찰 상한</a><a class="btn chip" href="#/calc?tab=court" ${tab === "court" ? 'aria-current="true"' : ""}>법원 물건 점검</a></div>`;
      return head + (tab === "bid" ? bidForm(params) : courtForm());
    },

    more() {
      const t = store.get("daily", false);
      return `<h1>더보기</h1>
        ${window.NativeApp ? `<h2>알림</h2><div class="panel"><label class="check"><input type="checkbox" data-act="daily" ${t ? "checked" : ""} />매일 아침 8시에 맡긴 일 확인 알림</label>
          <p class="note">관심 물건은 저장할 때 마감 하루 전 알림이 함께 예약됩니다. 알림은 기기가 스스로 울리며 서버를 거치지 않습니다.</p></div>` : ""}
        <h2>용어</h2><div class="panel">${GLOSSARY.map(([k, v]) => `<details><summary>${k}</summary><p>${v}</p></details>`).join("")}</div>
        <h2>자료 출처</h2><div class="panel"><p>공매 물건은 한국자산관리공사 온비드, 시세는 국토교통부 실거래가를 공공데이터포털을 통해 받았습니다.</p>
          <p>이 앱은 정부기관, 법원, 한국자산관리공사와 관계가 없는 개인 개발 앱입니다.</p>
          <p class="row"><a href="https://www.data.go.kr/data/15157207/openapi.do" target="_blank" rel="noopener noreferrer">온비드 자료</a><a href="https://www.data.go.kr/data/15126468/openapi.do" target="_blank" rel="noopener noreferrer">실거래가 자료</a><a href="https://www.courtauction.go.kr" target="_blank" rel="noopener noreferrer">법원경매정보</a></p></div>
        <h2>내 정보</h2><div class="panel"><p>회원가입이 없습니다. 관심 물건, 맡긴 조건, 계산 내용은 이 기기에만 저장됩니다.</p>
          <p class="row">${window.NativeApp ? "" : `<a href="../home/">소개</a>`}<a href="privacy.html">개인정보 처리방침</a><a href="${esc(CFG.contact)}" target="_blank" rel="noopener noreferrer">문의</a></p>
          <button data-act="wipe">저장한 내용 모두 지우기</button></div>`;
    },
  };

  const GLOSSARY = [
    ["공매와 경매", "경매는 법원이, 공매는 주로 한국자산관리공사가 온비드에서 진행합니다. 공매에는 법원경매의 인도명령 제도가 없어 점유자가 버티면 소송이 필요할 수 있습니다."],
    ["말소기준권리", "낙찰되면 이 권리와 그 뒤에 생긴 권리 대부분이 사라집니다. 보통 가장 빠른 근저당, 압류, 가압류 등이 기준입니다."],
    ["대항력", "세입자가 새 주인에게도 계속 살 권리와 보증금을 주장할 수 있는 힘입니다. 점유와 전입신고를 마친 다음 날 0시에 생깁니다."],
    ["유찰", "입찰자가 없어 다음 회차로 넘어간 것입니다. 보통 최저가가 내려갑니다."],
    ["지분 매각", "부동산 전체가 아니라 여러 주인 가운데 한 사람의 몫만 파는 것입니다."],
    ["유치권", "공사대금 등을 받을 때까지 그 부동산을 점유할 수 있는 권리입니다."],
    ["법정지상권", "땅과 건물의 주인이 달라졌을 때 건물 주인이 땅을 계속 쓸 수 있는 권리입니다."],
  ];

  function flagHtml(f) { return `<li class="flag ${f.level}"><h3>${esc(f.title)}</h3><p>${esc(f.why)}</p><p class="note">근거: ${esc(f.evidence)}</p></li>`; }
  function reportHtml(m) {
    const ev = (m.events || []).filter((e) => S.byId.has(e.id));
    return `<section class="report ${m.unread ? "has-news" : ""}"><h3>${esc(m.labels.join(", "))}</h3>
      <p class="sub num">지금 맞는 물건 ${m.count ?? 0}건</p>
      ${ev.slice(0, 6).map((e) => { const it = S.byId.get(e.id); return `<a class="event num" href="#/item/${encodeURIComponent(e.id)}"><b>${e.kind === "new" ? "새 물건" : "가격 인하"}</b> ${esc(it.name)}, ${e.kind === "drop" ? `${Core.won(e.from)}에서 ${Core.won(e.to)}` : Core.won(it.min)}</a>`; }).join("")}
      <div class="row"><a class="btn text" href="#/find?${esc(missionQuery(m))}">물건 보기</a><button class="text" data-act="mission-del" data-v="${esc(m.id)}">그만 맡기기</button></div></section>`;
  }
  function fmtDt(s) { return s ? s.replace("T", " ").replace(/-/g, ".") : "미기재"; }
  function area(m2) { return `${m2.toLocaleString()}㎡ (${(m2 / 3.3058).toFixed(1)}평)`; }
  function updatedText() {
    const m = S.meta;
    if (!m) return "";
    return m.mode === "sample" ? "화면 확인용 예시 물건입니다." : `온비드 공매 ${S.items.length.toLocaleString()}건, ${fmtDt(m.generatedAt.slice(0, 16))} 기준`;
  }

  // ── 계산 화면 ──
  const BID_FIELDS = [
    ["sale", "예상 매도가 (만원)", ""], ["profit", "목표 수익 (만원)", 3000], ["taxRate", "취득세 등 (%)", 1.1], ["sellRate", "매도 비용 (%)", 0.5],
    ["repair", "수리비 (만원)", 500], ["evict", "명도비 (만원)", 300], ["takeover", "떠안을 금액 (만원)", 0], ["ltv", "대출 비율 (%)", 60],
    ["interest", "대출 금리 (%)", 5], ["months", "보유 기간 (개월)", 6],
  ];
  const MAN_FIELDS = ["sale", "profit", "repair", "evict", "takeover"];
  function bidForm(params) {
    const it = S.byId.get(params.get("item"));
    const v = Object.fromEntries(BID_FIELDS.map(([k, , d]) => [k, d]));
    if (it) {
      if (it.market) v.sale = Math.round(it.market.median / 10000);
      if (!Core.HOUSING.includes(it.type) || it.type === "오피스텔") v.taxRate = 4.6;
      if (!it.bld) { v.repair = 0; v.evict = 0; }
    }
    if (params.get("takeover")) v.takeover = Math.round(+params.get("takeover") / 10000) || 0;
    return `${it ? `<p>${esc(it.name)}<br /><span class="sub num">최저입찰가 ${Core.won(it.min)}</span></p>` : `<p class="sub">되팔 가격과 남기고 싶은 금액을 넣으면 넘지 말아야 할 입찰가를 알려 드립니다.</p>`}
      <form data-form="bid" data-min="${it ? it.min : 0}"><div id="bid-result"></div><div class="grid">${BID_FIELDS.map(([k, l]) => `<label>${l}<input name="${k}" type="number" inputmode="decimal" min="0" step="any" value="${esc(v[k])}" /></label>`).join("")}</div>
      <p class="note">취득세율은 주택 수, 가격, 면적, 지역에 따라 달라집니다. 직접 확인해 바꿔 주세요. 양도소득세와 보유세는 포함하지 않았습니다.</p></form>`;
  }
  function renderBid(form) {
    const p = {};
    BID_FIELDS.forEach(([k]) => { p[k] = (+form.elements[k].value || 0) * (MAN_FIELDS.includes(k) ? 10000 : 1); });
    const box = $("bid-result"), min = +form.dataset.min;
    if (!p.sale) { box.innerHTML = `<div class="result">예상 매도가를 넣으면 바로 계산합니다.</div>`; return; }
    const r = Core.bidCeiling(p), over = min && r.max < min;
    box.innerHTML = `<div class="result ${over || !r.max ? "bad" : ""}" role="status"><p class="sub">목표 수익을 지키는 최대 입찰가</p><p class="big num">${r.max ? Core.won(r.max) : "입찰 불가"}</p>
      <p>${over || !r.max ? "이 조건에서는 최저가에 낙찰받아도 목표 수익이 남지 않습니다. 이번에는 쉬는 편이 낫습니다." : "이 금액을 넘기면 목표 수익이 줄어듭니다."}</p>
      <dl class="facts num"><dt>본전이 되는 입찰가</dt><dd>${r.breakeven ? Core.won(r.breakeven) : "없음"}</dd>${min ? `<dt>최저가에 낙찰받을 때 수익</dt><dd>${Core.signedWon(r.profitAt(min))}</dd>` : ""}
      ${r.max ? `<dt>필요한 현금</dt><dd>${Core.won(r.cash)}</dd><dt>취득세 등</dt><dd>${Core.signedWon(r.tax)}</dd><dt>대출 이자</dt><dd>${Core.signedWon(r.interest)}</dd>` : ""}</dl></div>`;
  }
  function courtForm() {
    const extra = [["share", "지분 매각"], ["lien", "유치권 신고"], ["superficies", "법정지상권 가능성"], ["injunction", "선순위 가처분, 가등기"], ["farm", "농지"], ["resale", "재매각"]];
    return `<p class="sub">법원경매정보에서 본 매각물건명세서 내용을 옮겨 적으면 위험 순서대로 정리해 드립니다. 입력한 내용은 전송하거나 저장하지 않습니다.</p>
      <p><a href="https://www.courtauction.go.kr" target="_blank" rel="noopener noreferrer">법원경매정보 열기</a></p>
      <form data-form="court"><div class="grid">
        <label>임차인<select name="tenant"><option value="">모름</option><option value="yes">있음</option><option value="no">없음</option></select></label>
        <label>배당요구<select name="claim"><option value="">모름</option><option value="yes">했음</option><option value="no">안 했음</option></select></label>
        <label>임차인 전입일<input type="date" name="moveIn" /></label><label>말소기준권리일<input type="date" name="base" /></label>
        <label>보증금 (만원)<input type="number" name="deposit" min="0" inputmode="numeric" /></label></div>
        <h2>명세서에 적힌 내용</h2>${extra.map(([k, l]) => `<label class="check"><input type="checkbox" name="extra" value="${k}" />${l}</label>`).join("")}
        <button class="primary wide">점검하기</button></form><div id="court-result" tabindex="-1"></div>`;
  }
  function renderCourt(form) {
    const d = new FormData(form);
    const r = Core.checkManual({
      tenant: d.get("tenant"), claim: d.get("claim"), moveIn: d.get("moveIn"), base: d.get("base"),
      deposit: (+d.get("deposit") || 0) * 10000, extra: d.getAll("extra"),
    });
    const box = $("court-result");
    box.innerHTML = `<h2>점검 결과</h2>${r.flags.length ? `<ul class="list">${r.flags.map(flagHtml).join("")}</ul>` : `<div class="panel"><p>입력한 내용에서는 위험 신호를 찾지 못했습니다. 안전하다는 뜻은 아닙니다.</p></div>`}
      <h2>입찰 전에 할 일</h2><div class="panel"><ul class="todo">${r.todo.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></div>
      <p><a class="btn primary wide" href="#/calc${r.takeover ? `?takeover=${r.takeover}` : ""}">입찰 상한 계산하기</a></p>
      <p class="note">입력값만으로 정리한 참고 정보이며 법률 자문이 아닙니다.</p>`;
    box.focus();
  }

  // ── 라우팅 ──
  function parseHash() {
    const [path, qs] = location.hash.replace(/^#\/?/, "").split("?");
    const [name, id] = path.split("/");
    return { name: name || "home", id: id ? decodeURIComponent(id) : "", params: new URLSearchParams(qs || "") };
  }
  let lastHash = null;
  function render() {
    const r = parseHash();
    const name = views[r.name] ? r.name : "home";
    // 달력과 지도 안에서 고르는 것만 바꿀 때는 보던 위치를 지킨다
    const moved = location.hash !== lastHash && !(["calendar", "map"].includes(name) && lastHash?.startsWith(`#/${name}`));
    lastHash = location.hash;
    // 물건 목록이 없어도 계산과 더보기는 쓸 수 있어야 한다
    view.innerHTML = !S.meta && !["calc", "more"].includes(name)
      ? `<h1>물건을 불러오지 못했습니다</h1><p>인터넷 연결을 확인하고 다시 시도하세요. 계산은 연결 없이도 쓸 수 있습니다.</p><button class="primary" data-act="reload">다시 시도</button>`
      : views[name](r.params, r.id);
    const tab = ["item", "map", "calendar"].includes(name) ? "find" : name;
    document.querySelectorAll(".tabs a").forEach((a) => {
      if (a.dataset.tab === tab) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    if (name === "missions") {
      const ms = missions();
      if (ms.some((m) => m.unread)) store.set("missions", ms.map((m) => ({ ...m, unread: false })));
    }
    $("mission-dot").hidden = !missions().some((m) => m.unread);
    const bid = view.querySelector('[data-form="bid"]');
    if (bid) renderBid(bid);
    if (moved) window.scrollTo(0, 0);
    if (S.focus) { view.querySelector(`[data-filter][name="${S.focus}"]`)?.focus({ preventScroll: true }); S.focus = ""; }
    // 목록 화면에만 광고. 위험 점검과 계산 화면에는 넣지 않는다
    window.NativeApp?.setAds(CFG.ads && ["home", "find"].includes(name));
  }

  // ── 동작 ──
  const acts = {
    more() { S.find.shown += PAGE; render(); },
    async reload() { await loadData(); showBanner(); render(); },
    fav(id) {
      const list = favs(), on = !list.includes(id);
      if (!store.set("favs", on ? [...list, id] : list.filter((x) => x !== id))) return;
      render();
      const it = S.byId.get(id);
      if (on && window.NativeApp) {
        window.NativeApp.remind(it).then((ok) => toast(ok ? "관심 물건에 저장하고 마감 하루 전 알림을 예약했습니다." : "관심 물건에 저장했습니다."));
      } else { window.NativeApp?.unremind(id); toast(on ? "관심 물건에 저장했습니다." : "관심 물건에서 뺐습니다."); }
    },
    "mission-add"() {
      const p = criteria(S.find.params), ms = missions(), qs = query(p.params);
      if (ms.some((m) => missionQuery(m) === qs)) return toast("이미 맡긴 조건입니다.");
      if (ms.length >= 10) return toast("조건은 10개까지 맡길 수 있습니다.");
      const m = { id: String(Date.now()), raw: p.q, query: qs, cond: p.cond, labels: p.labels, seen: {}, events: [] };
      const r = Core.checkMission(m, S.items, now());
      Object.assign(m, { seen: r.seen, checkedAt: Date.now(), count: r.hits.length });
      if (!store.set("missions", [...ms, m])) return;
      toast("조건을 맡았습니다. 다음에 앱을 열면 달라진 점을 알려 드립니다.");
      location.hash = "#/missions";
    },
    "mission-del"(id) { store.set("missions", missions().filter((m) => m.id !== id)); render(); toast("맡긴 조건을 지웠습니다."); },
    copy(v) { navigator.clipboard?.writeText(v).then(() => toast("관리번호를 복사했습니다."), () => toast(`관리번호: ${v}`)); },
    async daily(_, el) {
      const ok = await window.NativeApp.setDaily(el.checked);
      if (!ok && el.checked) { el.checked = false; toast("기기 설정에서 알림을 허용해 주세요."); }
      store.set("daily", el.checked);
    },
    wipe() {
      if (!confirm("관심 물건과 맡긴 조건을 모두 지울까요? 되돌릴 수 없습니다.")) return;
      Object.keys(localStorage).filter((k) => k.startsWith("agent:")).forEach((k) => localStorage.removeItem(k));
      window.NativeApp?.clearAll(); window.caches?.delete(LAST); render(); toast("모두 지웠습니다.");
    },
  };
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]");
    if (b && b.type !== "checkbox") acts[b.dataset.act]?.(b.dataset.v, b);
  });
  document.addEventListener("change", (e) => {
    const t = e.target;
    if (t.matches("[data-sort]")) { S.find.sort = t.value; S.find.shown = PAGE; render(); view.querySelector("[data-sort]")?.focus(); }
    if (t.matches("[data-filter]")) {
      const h = parseHash(), base = h.name === "find" ? S.find.params : h.params, patch = { [t.name]: t.value };
      if (t.name === "sido") patch.area = "";
      if (h.name === "calendar") patch.d = null;
      S.focus = t.name;
      location.hash = `#/${h.name}?${query(base, patch)}`;
    }
  });
  document.addEventListener("change", (e) => { if (e.target.matches("input[type=checkbox][data-act]")) acts[e.target.dataset.act]?.(null, e.target); });
  document.addEventListener("input", (e) => { const f = e.target.closest('[data-form="bid"]'); if (f) renderBid(f); });
  document.addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target;
    if (f.dataset.form === "ask") {
      const q = f.elements.q.value.trim(), patch = { q };
      // 버튼으로 고른 조건은 새 문장이 같은 항목을 말하지 않을 때만 이어 쓴다
      const said = Core.parseQuery(q, S.items).cond, old = parseHash().name === "find" ? S.find.params : [];
      Object.entries(Core.FILTERS).forEach(([p, key]) => { if (said[key] !== undefined || (p === "area" && said.sido) || !new URLSearchParams(old).get(p)) patch[p] = null; });
      const next = `#/find?${query(old, patch)}`;
      f.elements.q.blur();
      if (location.hash === next) render(); else location.hash = next;
    } else if (f.dataset.form === "court") renderCourt(f);
  });
  document.addEventListener("error", (e) => { 
    const c = e.target.classList;
    if (c?.contains("hero-photo")) e.target.remove();
    else if (c?.contains("pic")) e.target.outerHTML = noPic(e.target.dataset.type);
  }, true);

  function showBanner() {
    const b = $("banner"), m = S.meta;
    const old = m && m.mode === "live" && now() - new Date(m.generatedAt) > 48 * 3600e3;
    b.hidden = !m || !(m.mode === "sample" || old);
    b.textContent = m?.mode === "sample" ? "모두 가상의 예시 물건입니다. 실제 입찰 물건이 아닙니다."
      : "물건 정보가 이틀 넘게 갱신되지 않았습니다. 온비드 원문을 확인하세요.";
  }
  window.addEventListener("hashchange", render);
  // 앱을 닫지 않고 다시 열어도 새 자료와 비교한다. 입력 중인 계산 화면은 다시 그리지 않는다
  document.addEventListener("visibilitychange", async () => {
    if (document.hidden || Date.now() - loadedAt < 30 * 60e3) return;
    await loadData(); showBanner();
    if (parseHash().name !== "calc" && !view.contains(document.activeElement)) render();
    else $("mission-dot").hidden = !missions().some((m) => m.unread);
  });
  loadData().then(() => { showBanner(); render(); });
})();
