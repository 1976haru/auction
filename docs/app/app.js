/* docs/app/app.js  화면. 로직은 core.js, 네이티브 기능(광고·알림)은 mobile/src/native.js */
"use strict";
(function () {
  const CFG = window.APP_CONFIG;
  const $ = (id) => document.getElementById(id);
  const view = $("view");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const now = () => new Date();
  const PAGE = 30;
  const S = { stats: null, items: [], byId: new Map(), meta: null, find: { params: new URLSearchParams(), sort: "end", shown: PAGE } };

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
    // 수천 건에 되풀이되는 글은 표로 따로 받아 붙인다
    if (d.texts) d.items = d.items.map(({ f, u, ...i }) => ({ ...d.base, start: i.end, ...i, flags: f.map((n) => ({ ...d.texts[n] })), unknowns: [...d.texts[u]] }));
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
    const mine = own();
    data.items.forEach((i) => applyOwn(i, mine));
    try { S.stats ??= await (await fetchData(CFG.dataUrl.replace(/[^/]+$/, "stats.json"))).json(); } catch (e) { console.warn("stats", String(e)); }
    S.items = data.items.filter((i) => Core.daysLeft(i.end, now()) >= 0);
    S.byId = new Map(S.items.map((i) => [i.id, i]));
    // 지난번보다 오래된 자료로 비교하면 다음에 이미 본 물건을 새 물건으로 알리게 된다
    if (data.generatedAt >= store.get("checkedData", "")) {
      runMissions();
      followFavs();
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
    data.items.forEach((i) => {
      i.start = move(i.start); i.end = move(i.end);
      (i.history || []).forEach((h) => { h.date = move(h.date + "T00:00").slice(0, 10); });
    });
  }
  // 관심 물건을 지난번 기록과 비교해 달라진 점을 모은다
  const caps = () => store.get("caps", {});
  function followFavs() {
    const r = Core.follow(store.get("trace", {}), favs(), S.byId, caps(), now());
    const old = store.get("news", []).filter((e) => favs().includes(e.id) && Date.now() - e.at < 14 * 864e5);
    store.set("trace", r.next);
    store.set("news", [...r.events.map((e) => ({ ...e, at: Date.now() })), ...old].slice(0, 30));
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
    const names = (it.flags.find((f) => f.level === lv) || it.flags[0])?.title;
    const more = it.flags.length > 1 ? ` 외 ${it.flags.length - 1}건` : "";
    return `<span class="risk ${lv}">${lv === "none" ? "발견된 위험 신호 없음" : lv === "unchecked" ? "권리 확인 전" : `${Core.RISK_LABEL[lv]}: ${esc(names)}${more}`}</span>`;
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
  // 예시 물건에는 사진 대신 종류별 그림을 넣는다
  function scene(it) {
    const n = [...it.id].reduce((s, c) => s + c.charCodeAt(0), 0) % 3, wall = ["#e9dcc8", "#d8e0e6", "#ead0c0"][n], sky = ["#bfe0f0", "#f6d9b8", "#cfe3da"][n];
    const box = (x, y, w, h, f) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${f}"/>`;
    const win = (x, y, w, h, cols, rows) => { let s = ""; for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) s += box(x + (w / cols) * (c + 0.25), y + (h / rows) * (r + 0.25), (w / cols) * 0.5, (h / rows) * 0.5, (r + c + n) % 4 ? "#6f8ea3" : "#ffe08a"); return s; };
    const tower = (x, y, w, c, r) => box(x, y, w, 82 - y, wall) + win(x, y + 1, w, 78 - y, c, r);
    const art = {
      아파트: () => tower(14, 26, 28, 3, 7) + tower(48, 14, 32, 3, 8) + tower(86, 32, 24, 2, 6),
      빌라: () => tower(26, 36, 68, 4, 3) + box(22, 32, 76, 5, "#9b6a4f"),
      오피스텔: () => tower(40, 8, 42, 5, 9) + box(34, 66, 54, 16, "#5b7486"),
      단독주택: () => box(32, 48, 56, 34, wall) + '<path d="M24 50L60 24l36 26z" fill="#a8553e"/>' + win(34, 52, 22, 18, 1, 1) + box(66, 60, 12, 22, "#6b4a3a"),
      상가: () => box(20, 40, 80, 42, wall) + box(20, 40, 80, 11, "#c4573f") + box(27, 56, 28, 26, "#6f8ea3") + box(62, 56, 30, 20, "#6f8ea3"),
      "공장/창고": () => '<path d="M14 82V44l22 12V44l22 12V44l22 12v26z" fill="#aab6bd"/>' + box(88, 20, 9, 62, "#8d6e63") + win(16, 60, 62, 18, 4, 1),
      토지: () => '<path d="M0 66q30-22 60-6t60-8v38H0z" fill="#8fb573"/><path d="M8 88l26-20M44 88l12-24M84 88l-6-24" stroke="#6f9657" stroke-width="2"/>',
    }[it.type];
    return `<svg viewBox="0 0 120 90" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${box(0, 0, 120, 90, sky)}<circle cx="102" cy="14" r="7" fill="#fff6d6"/>${box(0, 80, 120, 10, "#93ad7f")}${art ? art() : ""}</svg>`;
  }
  const noPic = (type) => `<span class="pic none">${svg(ICONS[type] || ICONS.단독주택)}<small>사진 없음</small></span>`;
  const picHtml = (it) => (it.thumb ? `<img class="pic" src="${esc(it.thumb)}" alt="" loading="lazy" data-type="${esc(it.type)}" />` : S.meta?.mode === "sample" ? `<span class="pic scene">${scene(it)}</span>` : noPic(it.type));
  const isCourt = (it) => it.src === "court";
  const hasMarket = () => S.items.some((i) => i.market), hasOnbid = () => S.items.some((i) => !isCourt(i));
  const srcTag = (it) => `<span class="src ${isCourt(it) ? "court" : "onbid"}">${isCourt(it) ? "법원경매" : "공매"}</span>`;
  const due = (it) => { const t = Core.dday(it.end, now()); return isCourt(it) ? t.replace("마감", "입찰") : t; };
  function itemHtml(it) {
    const r = Core.ratio(it), d = Core.daysLeft(it.end, now());
    return `<li><a class="item" href="#/item/${encodeURIComponent(it.id)}">${picHtml(it)}
      <span class="tagline full">${srcTag(it)}<span>${esc(it.type)}</span><span class="due ${d <= 3 ? "soon" : ""}">${due(it)}</span></span>
      <span class="name full">${esc(it.name)}</span>
      <span class="sub full">${esc([it.sido, it.sigungu, it.dong].filter(Boolean).join(" "))}</span>
      <span class="cost full num"><span class="price">${Core.won(it.min)}</span><span class="pct">${r === null ? "" : `감정가의 ${Math.round(r * 100)}%`}${it.fail ? `, 유찰 ${it.fail}회` : ""}</span></span>
      ${it.take ? `<span class="take full num">보증금 포함 ${Core.won(Core.realPrice(it))}</span>` : ""}
      <span class="full">${riskHtml(it)}</span></a></li>`;
  }
  const listHtml = (items) => `<ul class="list goods">${items.map(itemHtml).join("")}</ul>`;
  const askHtml = (q, label) => `<form class="ask" data-form="ask" role="search"><input name="q" type="search" value="${esc(q)}" placeholder="예: 경기 아파트 4억 이하" aria-label="원하는 물건을 말로 입력" enterkeyhint="search" autocomplete="off" /><button class="primary">${label}</button></form>`;
  const EXAMPLES = ["법원경매 아파트 5억 이하", "서울 빌라 3억 이하", "시세보다 싼 아파트", "이번 주 마감 위험 낮은 물건", "유찰 3회 이상 토지 농지 제외"];

  // ── 찾기 조건: 문장과 선택 버튼을 합친다. 모두 주소에 남아 뒤로 가기와 맡기기에 그대로 쓰인다 ──
  function criteria(params) {
    const q = params.get("q") || "", p = Core.parseQuery(q, S.items), keep = new URLSearchParams();
    ["q", ...Object.keys(Core.FILTERS)].forEach((k) => { if (params.has(k)) keep.set(k, params.get(k)); });
    const cond = Core.applyFilters(p.cond, params);
    const labels = Core.describe(cond);
    // 알아들은 말이 하나도 없으면 전체 물건을 결과처럼 보여 주지 않는다
    if (p.rest && !labels.length) cond.none = true;
    return { q, cond, rest: p.rest, labels, params: keep };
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
  const types = () => ["아파트", "빌라", "오피스텔", "단독주택", "상가", "토지", S.items.some((i) => i.type === "공장/창고") ? "공장/창고" : "기타"];
  function filterHtml(c) {
    const pick = (name, label, value, options) => {
      const list = value && !options.some(([v]) => String(v) === String(value)) ? [...options, [value, Core.describe({ [Core.FILTERS[name]]: value })[0]]] : options;
      return `<select class="chip ${value ? "on" : ""}" name="${name}" data-filter aria-label="${label}"><option value="">${label}</option>${list.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(value ?? "") ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>`;
    };
    const d = c.cond, same = (v) => [v, v];
    return `<div class="chips" role="group" aria-label="조건 선택">
      ${pick("sido", "지역", d.sido, Core.SIDO_KEYS.map(same))}
      ${d.sido || d.area ? pick("area", "시군구", d.area, areasOf(d).map(([a]) => same(a))) : ""}
      ${pick("type", "종류", d.type, [["주택", "주거용 전체"], ...types().map(same)])}
      ${pick("max", "가격", d.maxPrice, [0.5, 1, 2, 3, 5, 10].map((e) => [e * 1e8, `${Core.won(e * 1e8)} 이하`]))}
      ${pick("fail", "유찰", d.minFail, [1, 2, 3].map((n) => [n, `${n}회 이상`]))}
      ${pick("days", "마감", d.maxDays, [3, 7, 14, 30].map((n) => [n, `${n}일 안`]))}
      ${pick("safe", "위험", d.noHigh ? "1" : "", [["1", "위험 신호 제외"]])}</div>`;
  }
  function srcSwitch(name, c) {
    const n = (src) => count({ ...c.cond, src }).toLocaleString();
    return `<div class="switch srcs num" role="group" aria-label="경매 종류">${[["", "전체"], ["court", "법원경매"], ["onbid", "공매"]].map(([k, t]) => `<a href="#/${name}?${esc(query(c.params, { src: k }))}" ${k === (c.cond.src || "") ? 'aria-current="true"' : ""}>${t} <small>${n(k || undefined)}</small></a>`).join("")}</div>`;
  }
  const hasCourt = () => S.items.some(isCourt);
  const noCourt = () => `<div class="panel"><h3>법원경매 자료는 준비 중입니다</h3><p>지금은 법원경매정보에서 물건을 찾은 뒤, 명세서 내용을 옮겨 적어 점검할 수 있습니다.</p><div class="row"><a class="btn" href="https://www.courtauction.go.kr" target="_blank" rel="noopener noreferrer">법원경매정보 열기</a><a class="btn" href="#/calc?tab=court">직접 점검하기</a></div></div>`;
  function viewSwitch(on, params) {
    const s = query(params);
    return `<div class="switch" role="group" aria-label="보는 방식">${[["find", "목록"], ["map", "지도"], ["calendar", "달력"]].map(([k, t]) => `<a href="#/${k}?${esc(s || "q=")}" ${k === on ? 'aria-current="true"' : ""}>${t}</a>`).join("")}</div>`;
  }
  // ── 지도: 외부 지도 없이 그린다. 해안선은 단순하게 줄인 것이고 제주는 위로 당겨 놓았다 ──
  const COAST = [[126.6, 37.83], [126.7, 37.95], [127.1, 38.28], [127.8, 38.32], [128.3, 38.45], [128.36, 38.61], [128.6, 38.2], [128.95, 37.75], [129.2, 37.35], [129.42, 37.05], [129.42, 36.6], [129.38, 36.2], [129.57, 36.02], [129.45, 35.65], [129.35, 35.4], [129.2, 35.17], [128.95, 35.05], [128.65, 35.05], [128.6, 34.8], [128.35, 34.85], [128.05, 34.9], [127.95, 34.75], [127.75, 34.7], [127.6, 34.85], [127.4, 34.6], [127.15, 34.5], [126.9, 34.42], [126.55, 34.3], [126.3, 34.5], [126.4, 34.75], [126.28, 35], [126.42, 35.3], [126.5, 35.6], [126.7, 35.85], [126.55, 36.15], [126.5, 36.4], [126.3, 36.6], [126.15, 36.8], [126.4, 36.95], [126.75, 36.95], [126.85, 37.15], [126.65, 37.35], [126.6, 37.6]];
  const SIDO_AT = {
    서울: [127, 37.62], 인천: [126.32, 37.5], 경기: [127.4, 37.2], 강원: [128.4, 37.8], 충북: [127.95, 36.85], 충남: [126.6, 36.6], 세종: [127.25, 36.72],
    대전: [127.42, 36.28], 경북: [128.8, 36.5], 대구: [128.55, 35.98], 울산: [129.38, 35.62], 부산: [129.2, 35.12], 경남: [128.2, 35.35], 전북: [127.1, 35.78],
    광주: [126.75, 35.28], 전남: [127.05, 34.78], 제주: [126.55, 33.38],
  };
  const MAP_W = 340;
  function mapSvg(height, k, cx, cy, inner, label) {
    const at = (lng, lat) => [((lng - cx) * k * 0.81 + MAP_W / 2).toFixed(1), ((cy - lat) * k + height / 2).toFixed(1)];
    const jeju = Array.from({ length: 16 }, (_, i) => [126.55 + 0.42 * Math.cos((i * Math.PI) / 8), 33.38 + 0.17 * Math.sin((i * Math.PI) / 8)]);
    const path = (pts) => `M${pts.map((p) => at(...p).join(" ")).join("L")}Z`;
    return (jejuUp) => `<svg class="kr num" viewBox="0 0 ${MAP_W} ${height}" role="group" aria-label="${esc(label)}"><path class="land" d="${k > 420 ? "" : path(COAST)}${path(jeju.map(([x, y]) => [x, y + jejuUp]))}"/>${inner(at)}</svg>`;
  }
  function nationMap(c, counts) {
    const top = Math.max(1, ...Object.values(counts)), up = 0.72;
    return mapSvg(476, 98, 127.75, 36.2, (at) => Object.entries(SIDO_AT).map(([k, [lng, lat]]) => {
      const n = counts[k], [x, y] = at(lng, lat + (k === "제주" ? up : 0));
      return `<a class="lv${n ? Math.ceil((n / top) * 3) : 0}" href="#/map?${esc(query(c.params, { sido: k, area: "" }))}" aria-label="${k} ${n}건"><rect x="${x - 23}" y="${y - 19}" width="46" height="38" rx="10"/><text x="${x}" y="${y - 4}">${k}</text><text class="n" x="${x}" y="${+y + 13}">${n.toLocaleString()}</text></a>`;
    }).join(""), "전국 지도, 지역별 물건 수")(up);
  }
  // 물건이 많으면 시군구, 그다음 동으로 묶어 한 표시로 보여 준다
  function clusters(pts, params) {
    if (pts.length <= 10) return pts.map((i) => ({ ...i, one: i }));
    const by = new Set(pts.map((i) => i.sigungu)).size > 1 ? "sigungu" : "dong", groups = new Map();
    pts.forEach((i) => groups.set(i[by], [...(groups.get(i[by]) || []), i]));
    const mean = (g, k) => g.reduce((s, i) => s + i[k], 0) / g.length;
    return [...groups].map(([name, g]) => (g.length === 1 ? { ...g[0], one: g[0] } : { name, n: g.length, lat: mean(g, "lat"), lng: mean(g, "lng"), court: g.every(isCourt),
      href: by === "sigungu" ? `#/map?${query(params, { area: name })}` : `#/find?${query(params, { area: name })}` })).sort((a, b) => (b.n || 1) - (a.n || 1)).slice(0, 26);
  }
  function areaMap(items, sido, params) {
    const pts = clusters(items.filter((i) => Number.isFinite(i.lat) && Number.isFinite(i.lng)), params);
    if (!pts.length) return "";
    const xs = pts.map((i) => i.lng), ys = pts.map((i) => i.lat), many = pts.some((i) => i.n), H = many ? 400 : 330, mid = (a) => (Math.max(...a) + Math.min(...a)) / 2, span = (a) => Math.max(...a) - Math.min(...a);
    const k = Math.min(1600, (many ? 280 : 220) / Math.max(span(xs) * 0.81, 0.01), (many ? 340 : 200) / Math.max(span(ys), 0.01)), placed = [];
    return mapSvg(H, k, mid(xs), mid(ys), (at) => pts.map((i) => {
      const [x0, y0] = at(i.lng, i.lat).map(Number), name = (i.one ? i.sigungu.split(" ").pop() || i.dong : i.name.split(" ").pop()).slice(0, 5), w = i.one ? 68 : name.length > 3 ? 64 : 54, h = many ? 33 : 36;
      // 겹치지 않는 가장 가까운 자리를 찾는다
      const free = ([a, b]) => a >= w / 2 && a <= MAP_W - w / 2 && b >= h / 2 && b <= H - h / 2 && !placed.some(([p, q, v]) => Math.abs(p - a) < (v + w) / 2 + 2 && Math.abs(q - b) < h + 2);
      let spot = [x0, y0];
      for (let r = 0; r < 200 && !free(spot); r += 6) for (let t = 0; t < 16 && !free(spot); t++) spot = [x0 + r * Math.cos((t * Math.PI) / 8), y0 + r * Math.sin((t * Math.PI) / 8)];
      // 제자리에서 너무 멀어지면 엉뚱한 곳처럼 보인다. 그런 지역은 아래 단추로만 고른다
      if (!i.one && Math.hypot(spot[0] - x0, spot[1] - y0) > 40) return "";
      const [x, y] = spot.map((v) => +v.toFixed(1)); placed.push([x, y, w]);
      const it = i.one, price = it && (it.min >= 1e8 ? `${(it.min / 1e8).toFixed(1)}억` : Core.won(it.min));
      return `<a class="pin ${(it ? isCourt(it) : i.court) ? "court" : "onbid"}" href="${esc(it ? `#/item/${encodeURIComponent(it.id)}` : i.href)}" aria-label="${esc(i.name)} ${it ? Core.won(it.min) : `${i.n}건`}">${many ? "" : `<path d="M${x0} ${y0}L${x} ${y}"/><circle cx="${x0}" cy="${y0}" r="3"/>`}<rect x="${x - w / 2}" y="${y - h / 2}" width="${w}" height="${h}" rx="9"/><text x="${x}" y="${y - 3}">${esc(name)}</text><text class="n" x="${x}" y="${y + 13}">${it ? price : `${i.n}건`}</text></a>`;
    }).join(""), `${sido} 물건 위치`)(0);
  }

  // ── 화면 ──
  const views = {
    home() {
      const by = (f, n = 5) => S.items.filter(f).sort(Core.SORTS.end.fn).slice(0, n), soon = by((i) => Core.daysLeft(i.end, now()) >= (isCourt(i) ? 1 : 0));
      const deals = S.items.filter((i) => Core.gap(i) > 0 && Core.riskLevel(i) !== "high").sort(Core.SORTS.gap.fn).slice(0, 4);
      const ms = missions(), news = ms.filter((m) => m.unread);
      const fav = favs().map((id) => S.byId.get(id)).filter(Boolean).sort(Core.SORTS.end.fn);
      const n = (src) => count({ src }).toLocaleString();
      return `<h1>어떤 물건을 찾고 있나요?</h1>
        <p class="sub">${updatedText()}</p>
        ${askHtml("", "찾기")}
        <div class="chips">${EXAMPLES.filter((e) => hasMarket() || !e.includes("시세")).map((e) => `<a class="btn chip" href="#/find?q=${encodeURIComponent(e)}">${esc(e)}</a>`).join("")}</div>
        <nav class="doors num" aria-label="경매 종류"><a class="court" href="#/find?src=court"><b>법원경매</b><span>${hasCourt() ? `${n("court")}건` : "직접 점검"}</span></a><a class="onbid" href="#/find?src=onbid"><b>공매</b><span>${hasOnbid() ? `${n("onbid")}건` : "연결 준비 중"}</span></a></nav>
        <nav class="kinds" aria-label="종류별로 찾기">${types().map((t) => `<a href="#/find?${esc(query([], { type: t }))}">${svg(ICONS[t] || ICONS["공장/창고"])}${t}</a>`).join("")}<a href="#/map?q=">${svg('<path d="M12 21s-7-6-7-11a7 7 0 0 1 14 0c0 5-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>')}지도</a></nav>
        ${news.length ? `<h2>맡긴 일 보고</h2>${news.map(reportHtml).join("")}` : ""}
        ${briefHtml(fav)}
        ${fav.length ? `<div class="row between head"><h2>관심 물건</h2>${fav.length > 1 ? `<a class="btn text" href="#/compare">나란히 비교</a>` : ""}</div>${listHtml(fav.slice(0, 5))}<p><button class="text" data-act="table" data-v="favs">관심 물건을 표로 복사</button></p>` : ""}
        <a class="report guide" href="#/guide"><b>경매가 처음이신가요?</b><span class="sub">물건 고르기부터 열쇠 받기까지 6단계로 알려 드립니다.</span></a>
        ${!hasMarket() && S.items.length ? `<h2>비서가 고른 물건</h2><div class="report">${wishHtml()}</div>` : ""}
        ${deals.length ? `<h2>시세보다 싼 물건</h2><p class="sub">떠안을 보증금까지 더해 비교했고, 높은 위험 신호가 있는 물건은 뺐습니다.</p>${listHtml(deals)}` : ""}
        <div class="row between head"><h2>입찰이 가까운 물건</h2><a class="btn text" href="#/calendar">입찰 달력</a></div>${soon.length ? listHtml(soon) : `<p class="empty">입찰 중이거나 예정인 물건이 없습니다.</p>`}
        ${news.length ? "" : ms.length ? `<h2>맡긴 일</h2><div class="report"><p>맡긴 조건 ${ms.length}개를 확인했습니다. 새로 나온 물건이나 가격 인하는 없습니다.</p><a href="#/missions">맡긴 일 보기</a></div>`
          : `<h2>대신 지켜보기</h2><div class="report"><p>찾은 조건을 맡겨 두면 앱을 열 때마다 새 물건과 가격 인하를 골라 알려 드립니다.</p><a class="btn" href="#/find">조건 만들기</a></div>`}`;
    },

    find(params) {
      const f = S.find;
      if ([...params.keys()].length) {
        if (query(params) !== query(f.params)) f.shown = PAGE;
        f.params = params;
      }
      const c = criteria(f.params);
      const hits = S.items.filter((i) => Core.matches(i, c.cond, now())).sort(Core.SORTS[f.sort].fn);
      return `<h1>물건 찾기</h1>${askHtml(c.q, "찾기")}${srcSwitch("find", c)}${filterHtml(c)}
        ${c.q ? `<div class="understood">${c.labels.length ? `이렇게 찾았습니다. ${c.labels.map((l) => `<span class="tag">${esc(l)}</span>`).join("")}` : c.rest ? "알아들은 조건이 없어 물건을 보여 드리지 않았습니다." : "조건이 없어 전체 물건을 보여 드립니다."}
          ${c.rest ? `<div class="sub">반영하지 못한 말: ${esc(c.rest)}${/역(\s|$)/.test(c.rest) ? ". 역 이름으로는 아직 찾지 못합니다. 동 이름이나 지도로 찾아 주세요." : ""}</div>` : ""}
          ${c.cond.minArea || c.cond.maxArea ? `<div class="sub">토지는 땅 면적, 나머지는 건물 면적으로 찾았습니다. 면적이 적혀 있지 않은 물건은 빠집니다.</div>` : ""}
          ${c.cond.no && !hits.length ? `<div class="sub">이 앱에는 앞으로 2주 안에 입찰하는 법원 물건만 있습니다. 기일이 더 멀거나 끝난 사건은 법원경매정보에서 확인하세요.</div>` : ""}</div>` : ""}
        ${viewSwitch("find", f.params)}
        <div class="row between"><p class="sub num count">물건 ${hits.length.toLocaleString()}건</p>
          <select class="plain" data-sort aria-label="정렬">${Object.entries(Core.SORTS).map(([k, s]) => `<option value="${k}" ${k === f.sort ? "selected" : ""}>${s.label}</option>`).join("")}</select></div>
        <div class="row tools">${c.labels.length ? `<button data-act="mission-add">이 조건 맡기기</button><a class="btn text" href="#/find?q=">조건 지우기</a>` : ""}${hits.length ? `<button class="text" data-act="table" data-v="find">표로 복사</button>` : ""}</div>
        ${hits.length ? listHtml(hits.slice(0, f.shown)) : c.cond.none ? `<div class="panel"><p>지역, 종류, 가격, 면적, 사건번호, 건물 이름으로 찾을 수 있습니다.</p><a class="btn" href="#/find?q=">전체 물건 보기</a></div>` : c.cond.src === "court" && !hasCourt() ? noCourt() : c.cond.src === "onbid" && !hasOnbid() ? `<div class="panel"><h3>공매 자료는 연결 준비 중입니다</h3><p>지금은 법원경매 물건만 볼 수 있습니다.</p><div class="row"><a class="btn" href="#/find?src=court">법원경매 보기</a><a class="btn" href="https://www.onbid.co.kr" target="_blank" rel="noopener noreferrer">온비드 열기</a></div></div>` : `<div class="panel"><p>조건에 맞는 물건이 지금은 없습니다. 조건을 맡겨 두면 나올 때 알려 드립니다.</p></div>`}
        ${hits.length > f.shown ? `<p><button class="wide" data-act="more">더 보기 (${(hits.length - f.shown).toLocaleString()}건 남음)</button></p>` : ""}`;
    },

    map(params) {
      const c = criteria(params), wide = { ...c.cond, sido: undefined, area: undefined }, sel = c.cond.sido;
      const counts = Object.fromEntries(Core.SIDO_KEYS.map((k) => [k, count({ ...wide, sido: k })])), areas = sel ? areasOf(c.cond) : [];
      const hits = sel ? S.items.filter((i) => Core.matches(i, c.cond, now())).sort(Core.SORTS.end.fn) : [], pins = sel ? areaMap(hits, sel, c.params) : "";
      return `<h1>지도에서 찾기</h1>${srcSwitch("map", c)}${filterHtml(c)}${viewSwitch("map", c.params)}
        ${sel ? `<div class="row between head"><h2>${esc(sel)} ${hits.length.toLocaleString()}건</h2><a class="btn text" href="#/map?${esc(query(c.params, { sido: "", area: "" }))}">전국 보기</a></div>
          ${pins ? `${pins}<p class="note">표시를 누르면 그 지역이나 물건으로 갑니다. 동네 정도만 맞춘 대략적인 위치입니다.${areas.length > 1 ? " 자리가 좁아 빠진 지역은 아래 단추에 있습니다." : ""}</p>` : ""}
          ${areas.length > 1 ? `<div class="chips">${areas.map(([a, n]) => `<a class="btn chip" href="#/map?${esc(query(c.params, { sido: sel, area: a === c.cond.area ? "" : a }))}" ${a === c.cond.area ? 'aria-current="true"' : ""}>${esc(a)} ${n}</a>`).join("")}</div>` : ""}
          ${hits.length ? listHtml(hits.slice(0, PAGE)) : `<p class="empty">이 지역에는 조건에 맞는 물건이 없습니다.</p>`}
          ${hits.length > PAGE ? `<p><a class="btn wide" href="#/find?${esc(query(c.params))}">목록에서 모두 보기</a></p>` : ""}`
          : `<p class="sub">지역을 누르면 가까이 보여 드립니다.</p>${nationMap(c, counts)}`}`;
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
      return `<h1>입찰 달력</h1><p class="sub">공매는 마감일, 법원경매는 매각기일에 표시합니다.</p>
        ${srcSwitch("calendar", c)}${filterHtml(c)}${viewSwitch("calendar", c.params)}
        <div class="chips"><a class="btn chip" href="${esc(link("", false))}" ${onlyFav ? "" : 'aria-current="true"'}>${c.labels.length ? "조건에 맞는 물건" : "전체 물건"}</a><a class="btn chip" href="${esc(link("", true))}" ${onlyFav ? 'aria-current="true"' : ""}>관심 물건만</a></div>
        <div class="row between"><a class="btn text" href="${esc(monthLink(-1))}">이전 달</a><b class="num">${ym.slice(0, 4)}년 ${+ym.slice(5)}월</b><a class="btn text" href="${esc(monthLink(1))}">다음 달</a></div>
        <table class="cal num"><thead><tr>${[..."일월화수목금토"].map((w) => `<th scope="col">${w}</th>`).join("")}</tr></thead><tbody>
        ${Core.monthWeeks(ym).map((w) => `<tr>${w.map((d) => {
          if (!d) return "<td></td>";
          const n = days.get(d)?.length || 0, cls = d === day0 ? "today" : "";
          return `<td>${n ? `<a class="${cls}" href="${esc(link(d))}" aria-label="${label(d)}, ${n}건 마감" ${d === sel ? 'aria-current="date"' : ""}>${+d.slice(8)}<span>${n > 999 ? "999+" : n}</span></a>` : `<span class="off ${cls}">${+d.slice(8)}</span>`}</td>`;
        }).join("")}</tr>`).join("")}</tbody></table>
        <h2>${label(sel)} 입찰 ${list.length.toLocaleString()}건</h2>
        ${list.length ? listHtml(list.slice(0, PAGE)) : `<p class="empty">${onlyFav && !days.size ? "마감을 기다리는 관심 물건이 없습니다. 물건 화면에서 관심 저장을 눌러 주세요." : "이날 마감되는 물건이 없습니다."}</p>`}
        ${list.length > PAGE ? `<p class="note">마감이 빠른 ${PAGE}건만 보여 드립니다. 찾기에서 조건을 좁혀 보세요.</p>` : ""}`;
    },

    missions() {
      const ms = missions();
      return `<h1>맡긴 일</h1><p class="sub">앱을 열 때마다 새 물건을 비교하고, 후보를 골라 이유와 함께 알려 드립니다. 조건은 이 기기에만 저장됩니다.</p>
        ${ms.length ? ms.map(reportHtml).join("") : `<div class="panel"><p>아직 맡긴 조건이 없습니다. 찾기에서 조건을 만든 뒤 ‘이 조건 맡기기’를 누르세요.</p><a class="btn primary" href="#/find">조건 만들기</a></div>`}`;
    },

    item(_, id) {
      const it = S.byId.get(id);
      if (!it) return `<h1>볼 수 없는 물건입니다</h1><p>입찰이 끝났거나 목록에서 빠진 물건입니다.</p><a class="btn" href="#/find">다른 물건 찾기</a>`;
      const r = Core.ratio(it), g = Core.gap(it), fav = favs().includes(it.id), lv = Core.riskLevel(it), court = isCourt(it), ev = Core.eviction(it);
      const place = [it.sido, it.sigungu, it.dong].filter(Boolean).join(" "), lot = addressOf(it), site = court ? "법원경매정보" : "온비드";
      const secs = [["risk", "위험"], ...(court ? [["rights", "권리와 배당"]] : []), ["price", "시세"], ...(court ? [["fore", "예상 낙찰가"], ["docs", "법원 서류"]] : []), ["reg", "등기부"], ["prep", "입찰 준비"], ["info", "기본 정보"]];
      return `${it.thumb ? `<img class="hero-photo" src="${esc(it.thumb)}" alt="물건 사진" loading="lazy" />` : S.meta.mode === "sample" ? `<div class="hero-photo scene">${scene(it)}<small>예시 그림</small></div>` : ""}
        <p class="tagline">${srcTag(it)}<span>${esc([it.kind === "법원경매" ? "" : it.kind, !it.usage || it.usage.includes(",") ? it.type : it.usage].filter(Boolean).join(", "))}</span></p>
        <h1>${esc(it.name)}</h1>
        <p class="sub">${esc(place)} <a href="https://map.kakao.com/link/search/${encodeURIComponent(lot)}" target="_blank" rel="noopener noreferrer">카카오맵에서 ${lot === place ? "동네" : "위치"} 보기</a></p>
        <div class="summary num"><div><span>${court ? "최저매각가격" : "최저입찰가"}</span><b class="big">${Core.won(it.min)}</b><span>${r === null ? "" : `감정가의 ${Math.round(r * 100)}%`}</span></div>
          <div class="when ${Core.daysLeft(it.end, now()) <= 3 ? "soon" : ""}"><span>${court ? "매각기일" : "입찰 마감"}</span><b class="big">${due(it)}</b><span>${fmtDt(it.end).slice(5)}</span></div></div>
        ${it.take ? `<div class="result bad num"><p><b>싸 보이지만 실제 부담은 더 큽니다.</b></p><dl class="facts"><dt>최저가</dt><dd>${Core.won(it.min)}</dd><dt>떠안을 보증금 (예상)</dt><dd>+ ${Core.won(it.take)}</dd><dt>실제 부담 (예상)</dt><dd><b>${Core.won(Core.realPrice(it))}</b></dd></dl></div>` : ""}
        ${fav ? `<div class="report next"><b>지금 할 일</b><p>${esc(stepOf(it).text)}</p></div>` : ""}
        <div class="actions"><button data-act="fav" data-v="${esc(it.id)}" aria-pressed="${fav}">${fav ? "관심 해제" : "관심 저장"}</button>
          <a class="btn primary" href="#/calc?item=${encodeURIComponent(it.id)}">입찰 상한 계산</a><a class="btn full" href="#/report/${encodeURIComponent(it.id)}">입찰 전 리포트 보기</a></div>
        <div class="chips jump" role="group" aria-label="항목 바로 가기">${secs.map(([k, t]) => `<button class="chip" data-act="jump" data-v="${k}">${t}</button>`).join("")}</div>
        <h2 id="s-risk" tabindex="-1">먼저 확인할 위험 ${it.flags.length || ""}</h2>
        ${it.flags.length ? `<ul class="list">${it.flags.map(flagHtml).join("")}</ul>` : `<div class="panel"><p>${lv === "unchecked" ? "법원 목록에는 위험 표시가 없지만, 권리와 임차인은 아직 확인하지 않은 물건입니다." : "제공된 정보에서는 위험 신호를 찾지 못했습니다."} 안전하다는 뜻은 아니며 아래 항목은 직접 확인해야 합니다.</p></div>`}
        ${ev ? `<div class="panel evict lv${ev.level}"><h3>명도 난이도: ${ev.label}</h3><p>${esc(ev.why)}</p></div>` : ""}
        ${it.unknowns.length ? `<h2>아직 모르는 것</h2><div class="panel"><ul class="todo">${it.unknowns.map((u) => `<li>${esc(u)}</li>`).join("")}</ul></div>` : ""}
        ${court && !it.rights ? `<h2 id="s-rights" tabindex="-1">권리와 배당</h2><div class="panel"><p>아직 권리를 확인하지 않은 물건입니다. 등기부와 매각물건명세서 내용을 넣으면 떠안을 돈을 계산해 이 물건에 저장해 드립니다.</p><div class="row"><a class="btn primary" href="#/calc?tab=registry&item=${encodeURIComponent(it.id)}">권리 확인하기</a><a class="btn" href="#/calc?tab=court&item=${encodeURIComponent(it.id)}">명세서 글 점검</a>${it.noted ? `<button class="text" data-act="own-del" data-v="${esc(it.id)}">저장한 내용 지우기</button>` : ""}</div></div>` : court ? `<h2 id="s-rights" tabindex="-1">권리와 배당</h2>${verdictHtml(it, it.min)}<h2>권리 순서</h2>${rightsHtml(Core.analyzeRights(it.rights, it.tenants, it.claimBy))}<div class="row"><a class="btn" href="#/calc?tab=registry&item=${encodeURIComponent(it.id)}">${it.own ? "내용 고치기, 새 등기부와 비교" : "직접 확인한 내용 넣기"}</a>${it.own ? `<button class="text" data-act="own-del" data-v="${esc(it.id)}">저장한 내용 지우기</button>` : ""}</div>
          <h2>예상 배당표</h2><form class="panel" data-form="dist" data-id="${esc(it.id)}"><label>낙찰가를 바꿔 보세요 (만원)<input name="bid" type="number" inputmode="numeric" min="0" step="100" value="${Math.round(it.min / 10000)}" /></label><div data-out>${distHtml(it.min, it)}</div></form>` : ""}
        ${it.history?.length ? `<h2>가격이 내려온 과정</h2><ol class="list hist num">${it.history.map((h) => `<li><span>${esc(h.date.slice(2).replace(/-/g, "."))}</span><progress max="${it.appraisal}" value="${h.price}" aria-hidden="true"></progress><b>${Core.won(h.price)}</b><span>${esc(h.result)}</span></li>`).join("")}</ol>` : ""}
        <h2 id="s-price" tabindex="-1">시세 비교</h2><div class="panel">${it.market ? `<dl class="facts num">
            <dt>최근 ${it.market.months}개월 실거래 중앙값</dt><dd>${Core.won(it.market.median)}</dd>
            <dt>거래 범위</dt><dd>${Core.won(it.market.low)} ~ ${Core.won(it.market.high)}</dd>
            <dt>${it.take ? "실제 부담과 차이" : "최저가와 차이"}</dt><dd><b>${g === null ? "알 수 없음" : g > 0 ? `${Core.won(g)} 쌈` : g < 0 ? `${Core.won(-g)} 비쌈` : "같음"}</b></dd></dl>
            <p class="note">같은 동에서 면적이 비슷한 거래 ${it.market.count}건 기준이며 단지, 층, 상태 차이는 반영하지 않았습니다. 낙찰가는 보통 최저가보다 높습니다.</p>`
          : `<p>${it.share ? "지분 물건이라 전체 시세와 비교하지 않습니다." : !hasMarket() ? "실거래가 자료는 연결 준비 중입니다. 국토교통부 실거래가 공개시스템에서 직접 확인하세요." : "비교할 만한 최근 실거래가 충분하지 않습니다. 주변 중개업소에서 시세를 확인하세요."}</p>`}</div>
        ${court ? foreHtml(it) + docsHtml(it) : ""}
        <h2 id="s-reg" tabindex="-1">등기부 확인</h2><div class="panel"><p>등기부는 대법원 인터넷등기소에서 수수료를 내고 열람합니다. 열람한 글을 붙여 넣으면 권리 순서를 정리해 드립니다.</p>
          <div class="row"><button data-act="copy" data-v="${esc(lot)}" data-name="주소">주소 복사</button><a class="btn" href="https://www.iros.go.kr" target="_blank" rel="noopener noreferrer">인터넷등기소 열기</a><a class="btn" href="#/calc?tab=registry${court ? `&item=${encodeURIComponent(it.id)}` : ""}">등기부 글 정리</a></div></div>
        <h2 id="s-prep" tabindex="-1">입찰 준비</h2><div class="panel">${prepHtml(it)}</div>
        <h2 id="s-info" tabindex="-1">기본 정보</h2><div class="panel"><dl class="facts num">
          <dt>감정가</dt><dd>${Core.won(it.appraisal)}</dd><dt>유찰</dt><dd>${it.fail}회</dd>
          ${it.bond ? `<dt>입찰보증금 (${it.bond}%)</dt><dd>${Core.won(it.min * it.bond / 100)}</dd>` : ""}
          ${court ? `<dt>매각기일</dt><dd>${fmtDt(it.end)}</dd>` : `<dt>입찰 기간</dt><dd>${fmtDt(it.start)}<br />~ ${fmtDt(it.end)}</dd>`}
          ${it.bld ? `<dt>건물 면적</dt><dd>${area(it.bld)}</dd>` : ""}${it.land ? `<dt>토지 면적</dt><dd>${area(it.land)}</dd>` : ""}
          <dt>${court ? "법원" : "공고 기관"}</dt><dd>${esc(it.org) || "미기재"}</dd><dt>${court ? "사건번호" : "물건관리번호"}</dt><dd>${esc(it.mgmtNo)}</dd></dl></div>
        <div class="actions"><button data-act="copy" data-v="${esc(it.mgmtNo)}" data-name="${court ? "사건번호" : "관리번호"}">${court ? "사건번호" : "관리번호"} 복사</button>
          <a class="btn" href="${court ? "https://www.courtauction.go.kr" : "https://www.onbid.co.kr"}" target="_blank" rel="noopener noreferrer">${site}에서 확인</a></div>
        <p class="note">${lv === "high" ? "위험 신호가 있는 물건입니다. 입찰 전에 법률 전문가와 상의하세요. " : ""}이 화면은 자료를 정리한 참고 정보이며 법률 자문이나 투자 권유가 아닙니다. 입찰 조건은 ${site} 원문이 우선합니다.</p>`;
    },

    report(_, id) {
      const it = S.byId.get(id);
      return it ? reportPage(it) : views.item(_, id);
    },

    guide() {
      return `<h1>처음 하는 경매</h1><p class="sub">법원경매 기준입니다. 공매는 온비드에서 인터넷으로 입찰하고 절차가 조금 다릅니다.</p><ol class="steps">${GUIDE.map(([t, d, links]) => `<li class="panel"><h2>${t}</h2><p>${d}</p><div class="row">${links.map(([l, h]) => `<a class="btn" href="${h}">${l}</a>`).join("")}</div></li>`).join("")}</ol>
        <p class="note">기간과 금액은 사건마다 다릅니다. 해당 법원의 공고와 매각물건명세서를 따르세요.</p>`;
    },

    compare() {
      const its = favs().map((id) => S.byId.get(id)).filter(Boolean).slice(-3);
      if (its.length < 2) return `<h1>관심 물건 비교</h1><p>관심 물건을 두 개 이상 저장하면 나란히 비교할 수 있습니다.</p><a class="btn primary" href="#/find">물건 찾기</a>`;
      const rank = Core.rankRisk(its, now()), pct = (i) => (Core.ratio(i) === null ? "" : `${Math.round(Core.ratio(i) * 100)}%`), g = (i) => Core.gap(i);
      const rows = [["구분", (i) => (isCourt(i) ? "법원경매" : "공매")], ["최저가", (i) => Core.won(i.min)], ["떠안을 돈", (i) => (i.rights ? Core.signedWon(i.take || 0) : "직접 확인")], ["감정가 대비", pct],
        ["시세보다", (i) => (g(i) === null ? "알 수 없음" : `${Core.won(Math.abs(g(i)))} ${g(i) >= 0 ? "쌈" : "비쌈"}`)], ["예상 낙찰가", (i) => { const f = Core.forecast(i, S.stats); return !f ? "해당 없음" : f.few ? "사례 부족" : f.odd.length ? "맞지 않을 수 있음" : Core.won(f.mean); }], ["위험 낮은 순위", (i) => (rank.get(i.id) ? `${rank.get(i.id)}위` : "확인 불가")], ["위험", (i) => Core.RISK_LABEL[Core.riskLevel(i)]], ["명도", (i) => Core.eviction(i)?.label || "해당 없음"],
        ["입찰", due], ["면적", (i) => area(i.bld || i.land)]];
      return `<h1>관심 물건 비교</h1><p class="sub">최근에 저장한 ${its.length}개를 나란히 놓았습니다.</p><div class="scroll"><table class="cmp num"><thead><tr><td></td>${its.map((i) => `<th scope="col"><a href="#/item/${encodeURIComponent(i.id)}">${esc(i.name)}</a></th>`).join("")}</tr></thead>
        <tbody>${rows.map(([t, f]) => `<tr><th scope="row">${t}</th>${its.map((i) => `<td>${esc(f(i))}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
        <p class="note">순위는 위험 신호의 수와 무게, 떠안을 돈의 비율로 매깁니다. 권리를 확인하지 않은 법원 물건은 순위를 매기지 않습니다. 가격이 좋은 순서가 아닙니다.</p>`;
    },

    calc(params) {
      const tabs = [["bid", "입찰 상한", "입찰 상한 계산"], ["registry", "등기부와 배당", "등기부 정리와 예상 배당"], ["court", "명세서 점검", "법원경매 물건 점검"]];
      const tab = tabs.find((t) => t[0] === params.get("tab")) || tabs[0];
      return `<h1>${tab[2]}</h1><div class="switch" role="group" aria-label="계산 종류">${tabs.map(([k, t]) => `<a href="#/calc${k === "bid" ? "" : `?tab=${k}`}" ${k === tab[0] ? 'aria-current="true"' : ""}>${t}</a>`).join("")}</div>`
        + { bid: bidForm, registry: registryForm, court: courtForm }[tab[0]](params);
    },

    more() {
      const t = store.get("daily", false);
      return `<h1>더보기</h1>
        <h2>화면</h2><div class="panel"><label class="check"><input type="checkbox" data-act="large" ${store.get("large", false) ? "checked" : ""} />글자와 버튼 크게 보기</label></div>
        ${window.NativeApp ? `<h2>알림</h2><div class="panel"><label class="check"><input type="checkbox" data-act="daily" ${t ? "checked" : ""} />매일 아침 8시에 맡긴 일 확인 알림</label>
          <h3>관심 물건 입찰 알림</h3><div class="row">${LEADS.map(([h, l]) => `<label class="check"><input type="checkbox" data-act="lead" value="${h}" ${leads().includes(h) ? "checked" : ""} />${l}</label>`).join("")}</div><p class="note">알림은 기기가 스스로 울리며 서버를 거치지 않습니다.</p></div>` : ""}
        <h2>용어</h2><div class="panel">${GLOSSARY.map(([k, v]) => `<details><summary>${k}</summary><p>${v}</p></details>`).join("")}</div>
        <h2>자료 출처</h2><div class="panel"><p>${hasOnbid() ? "공매 물건은 한국자산관리공사 온비드, 시세는 국토교통부 실거래가를 공공데이터포털을 통해 받습니다." : "공매 물건과 실거래가는 연결 준비 중입니다."}${hasCourt() && S.meta?.mode === "sample" ? " 법원경매 물건은 화면을 보여 드리려고 만든 예시입니다." : hasCourt() ? " 법원경매 물건의 출처는 대한민국 법원 법원경매정보(courtauction.go.kr)입니다. 매각공고 목록만 옮겼으며, 이후 바뀐 내용은 원문이 우선합니다." : ""}</p>
          <p>이 앱은 정부기관, 법원, 한국자산관리공사와 관계가 없는 개인 개발 앱입니다.</p>
          <p class="row"><a href="https://www.data.go.kr/data/15157207/openapi.do" target="_blank" rel="noopener noreferrer">온비드 자료</a><a href="https://www.data.go.kr/data/15126468/openapi.do" target="_blank" rel="noopener noreferrer">실거래가 자료</a><a href="https://www.courtauction.go.kr" target="_blank" rel="noopener noreferrer">법원경매정보</a></p></div>
        <h2>내 정보</h2><div class="panel"><p>회원가입이 없습니다. 관심 물건, 맡긴 조건, 물건에 저장한 권리 내용은 이 기기에만 저장됩니다.</p>
          <p class="row">${window.NativeApp ? "" : `<a href="${CFG.homeUrl || "../home/"}">소개</a>`}<a href="privacy.html">개인정보 처리방침</a><a href="${esc(CFG.contact)}" target="_blank" rel="noopener noreferrer">문의</a></p>
          <button data-act="wipe">저장한 내용 모두 지우기</button></div>`;
    },
  };

  const LEADS = [[72, "3일 전"], [24, "하루 전"], [2, "2시간 전"]];
  const leads = () => store.get("leads", [24]);
  const GUIDE = [
    ["예산 정하기", "낙찰가 말고도 취득세, 수리비, 이사 협의 비용이 듭니다. 가진 돈과 대출 가능 금액을 먼저 확인하세요.", [["입찰 상한 계산", "#/calc"]]],
    ["물건 고르기", "처음에는 위험 신호가 없고 시세를 알기 쉬운 아파트부터 보세요.", [["위험 낮은 아파트 보기", `#/find?${query([], { type: "아파트", safe: "1" })}`]]],
    ["권리 확인하기", "가장 중요한 단계입니다. 말소기준권리보다 먼저 전입한 임차인이 있으면 보증금을 떠안을 수 있습니다.", [["등기부와 배당 정리", "#/calc?tab=registry"], ["명세서 점검", "#/calc?tab=court"]]],
    ["현장 가 보기", "누가 살고 있는지, 관리비가 밀렸는지, 주변 중개업소의 실제 시세는 얼마인지 확인하세요.", [["지도에서 찾기", "#/map?q="]]],
    ["입찰하기", "신분증, 도장, 입찰보증금을 준비합니다. 보증금은 보통 최저매각가격의 10%입니다. 아침에 취하나 변경이 없는지 다시 보세요.", [["입찰 달력", "#/calendar"]]],
    ["잔금 내고 열쇠 받기", "매각허가가 확정되면 법원이 정한 기한까지 잔금을 냅니다. 점유자와 협의가 안 되면 잔금을 낸 뒤 6개월 안에 인도명령을 신청할 수 있습니다.", [["용어 보기", "#/more"]]],
  ];
  const GLOSSARY = [
    ["공매와 경매", "경매는 법원이, 공매는 주로 한국자산관리공사가 온비드에서 진행합니다. 공매에는 법원경매의 인도명령 제도가 없어 점유자가 버티면 소송이 필요할 수 있습니다."],
    ["말소기준권리", "낙찰되면 이 권리와 그 뒤에 생긴 권리 대부분이 사라집니다. 보통 가장 빠른 근저당, 압류, 가압류 등이 기준입니다."],
    ["대항력", "세입자가 새 주인에게도 계속 살 권리와 보증금을 주장할 수 있는 힘입니다. 점유와 전입신고를 마친 다음 날 0시에 생깁니다."],
    ["유찰", "입찰자가 없어 다음 회차로 넘어간 것입니다. 보통 최저가가 내려갑니다."],
    ["지분 매각", "부동산 전체가 아니라 여러 주인 가운데 한 사람의 몫만 파는 것입니다."],
    ["유치권", "공사대금 등을 받을 때까지 그 부동산을 점유할 수 있는 권리입니다."],
    ["법정지상권", "땅과 건물의 주인이 달라졌을 때 건물 주인이 땅을 계속 쓸 수 있는 권리입니다."],
  ];

  function rightsHtml(a) {
    const rows = [...a.rights.map((r) => ({ date: r.date, title: r.type, who: r.holder, amount: r.amount, why: r.why, tag: r.isBase ? ["base", "기준"] : r.stays ? ["stay", "남을 수 있음"] : a.base ? ["gone", "사라짐"] : ["", "확인 필요"] })),
      ...a.tenants.map((t) => ({ date: t.moveIn || "", title: "임차인 전입", who: `${t.name}${t.late ? ", 배당요구 늦음" : t.claims ? ", 배당요구 함" : t.claims === false ? ", 배당요구 안 함" : ", 배당요구 모름"}`, amount: t.deposit,
        why: t.senior === null ? "전입일이나 기준 날짜를 몰라 비교할 수 없습니다." : t.senior ? "기준보다 먼저 전입해, 받지 못한 보증금을 낙찰자에게 요구할 수 있습니다." : "기준과 같은 날이거나 늦게 전입해 낙찰자에게 보증금을 요구할 수 없습니다.", tag: t.senior === null ? ["", "확인 필요"] : t.senior ? ["stay", "대항력 있음"] : ["gone", "대항력 없음"] }))]
      .sort((x, y) => x.date.localeCompare(y.date));
    return `<ol class="list rights num">${rows.map((r) => `<li class="${r.tag[0]}"><span class="sub">${esc(r.date.replace(/-/g, ".") || "날짜 미상")}</span><div><b>${esc(r.title)}</b><span class="sub">${esc([r.who, r.amount ? Core.won(r.amount) : ""].filter(Boolean).join(", "))}</span></div><span class="state">${r.tag[1]}</span><span class="why">${esc(r.why)}</span></li>`).join("")}</ol>
      <p class="note">${a.base ? `${esc(a.base.date.replace(/-/g, "."))} ${esc(a.base.type)}이(가) 말소기준권리로 보입니다. 이보다 늦은 권리는 대부분 사라집니다.` : "말소기준권리를 찾지 못했습니다."} 예외가 있으니 매각물건명세서로 확인하세요.</p>`;
  }
  function distHtml(bid, it) {
    if (!(bid > 0)) return `<p class="sub">낙찰가를 넣으면 계산합니다.</p>`;
    const d = Core.distribute(bid, it);
    return `<table class="dist num"><thead><tr><th scope="col">받는 사람</th><th scope="col">받을 돈</th><th scope="col">배당</th></tr></thead><tbody>${d.rows.map((r) => `<tr><td>${esc(r.who || r.kind)}<span class="sub">${r.who ? esc(r.kind) : ""}</span></td><td>${Core.signedWon(r.claim)}</td><td class="${r.paid < r.claim ? "short" : ""}">${Core.signedWon(r.paid)}</td></tr>`).join("")}${d.left ? `<tr><td>남는 돈<span class="sub">소유자 등</span></td><td></td><td>${Core.won(d.left)}</td></tr>` : ""}</tbody></table>
      <p class="total ${d.takeover ? "short" : ""}" role="status">${d.takeover ? `낙찰자가 더 떠안을 보증금: ${Core.won(d.takeover)}` : "간이 계산에서는 떠안을 보증금이 없습니다."}</p>
      <p class="note">접수 날짜 순서로 나눈 간이 계산입니다. ${d.rule ? `소액임차인은 ${d.rule.since.slice(0, 4)}년 개정 기준(보증금 ${Core.won(d.rule.cap)} 이하, 최대 ${Core.won(d.rule.first)})으로 계산했습니다. ` : "소액임차인 우선변제는 반영하지 않았습니다. "}세금과 임금, 가압류 비율 배당은 빠져 있어 실제와 다를 수 있습니다. 근저당은 채권최고액 기준입니다.</p>`;
  }
  const PREP = {
    court: ["매각물건명세서, 현황조사서, 감정평가서 읽기", "등기부를 새로 열람해 바뀐 권리 확인", "현장에서 점유자와 상태 확인", "관리사무소에 체납 관리비 문의", "건축물대장에서 위반건축물 표시 확인", "대지권이 등기됐는지 확인", "신분증, 도장, 입찰보증금 준비", "당일 아침 취하나 변경 여부 확인"],
    onbid: ["공고문과 재산명세 읽기", "등기부를 새로 열람해 바뀐 권리 확인", "현장에서 점유자와 상태 확인", "관리사무소에 체납 관리비 문의", "건축물대장에서 위반건축물 표시 확인", "온비드 회원가입과 인증서 등록", "입찰보증금 입금 계좌와 마감 시각 확인"],
  };
  function prepHtml(it) {
    const list = PREP[isCourt(it) ? "court" : "onbid"], done = store.get("prep", {})[it.id] || [];
    return `<p class="sub num" data-prep-count>${list.length}개 중 ${done.length}개 확인</p>${list.map((t, i) => `<label class="check"><input type="checkbox" data-act="prep" data-v="${esc(it.id)}" value="${i}" ${done.includes(i) ? "checked" : ""} />${t}</label>`).join("")}`;
  }
  function flagHtml(f) { return `<li class="flag ${f.level}"><h3>${esc(f.title)}</h3><p>${esc(f.why)}</p><p class="note">근거: ${esc(f.evidence)}</p></li>`; }
  function reportHtml(m) {
    const ev = (m.events || []).filter((e) => S.byId.has(e.id));
    return `<section class="report ${m.unread ? "has-news" : ""}"><h3>${esc(m.labels.join(", "))}</h3>
      <p class="sub num">지금 맞는 물건 ${m.count ?? 0}건</p>
      ${ev.slice(0, 6).map((e) => { const it = S.byId.get(e.id); return `<a class="event num" href="#/item/${encodeURIComponent(e.id)}"><b>${e.kind === "new" ? "새 물건" : "가격 인하"}</b> ${esc(it.name)}, ${e.kind === "drop" ? `${Core.won(e.from)}에서 ${Core.won(e.to)}` : Core.won(it.min)}</a>`; }).join("")}
      ${pickHtml(S.items.filter((i) => Core.matches(i, m.cond, now())), m.cond.maxPrice)}
      <div class="row"><a class="btn text" href="#/find?${esc(missionQuery(m))}">물건 모두 보기</a><button class="text" data-act="mission-del" data-v="${esc(m.id)}">그만 맡기기</button></div></section>`;
  }
  function fmtDt(s) { return s ? s.replace("T", " ").replace(/-/g, ".") : "미기재"; }
  function area(m2) { return `${m2.toLocaleString()}㎡ (${(m2 / 3.3058).toFixed(1)}평)`; }
  // 법원 물건은 이름 앞에 지번이 있다. 읍면인데 리가 없으면 엉뚱한 곳이 나오므로 동네까지만 쓴다
  function addressOf(it) {
    const m = isCourt(it) && it.dong && it.name.startsWith(it.dong + " ") && it.name.match(/^\S+ (\S+리 )?(산 ?)?\d+(-\d+)?(?=\s|$)/);
    return [it.sido, it.sigungu, m && (m[1] || !/[읍면]$/.test(it.dong)) ? m[0] : it.dong].filter(Boolean).join(" ");
  }
  function updatedText() {
    const m = S.meta;
    if (!m) return "";
    return m.mode === "sample" ? "화면 확인용 예시 물건입니다." : `${[["법원경매", true], ["온비드 공매", false]].map(([k, c]) => [k, S.items.filter((i) => isCourt(i) === c).length]).filter(([, n]) => n).map(([k, n]) => `${k} ${n.toLocaleString()}건`).join(", ")}, ${fmtDt(m.generatedAt.slice(0, 16))} 기준`;
  }

  // ── 계산 화면 ──
  const BID_FIELDS = [
    ["sale", "예상 매도가 (만원)", ""], ["profit", "남기고 싶은 돈 (만원)", 3000], ["rate", "목표 수익률 (%)", 0], ["taxRate", "취득세 등 (%)", 4.6], ["sellRate", "매도 비용 (%)", 0.5],
    ["repair", "수리비 (만원)", 500], ["evict", "명도비 (만원)", 300], ["etc", "등기와 기타 비용 (만원)", 100], ["takeover", "떠안을 금액 (만원)", 0], ["ltv", "대출 비율 (%)", 60],
    ["interest", "대출 금리 (%)", 5], ["months", "보유 기간 (개월)", 6],
  ];
  const MAN_FIELDS = ["sale", "profit", "repair", "evict", "etc", "takeover"];
  const TAX_KINDS = [["home", "주택 85㎡ 이하"], ["bighome", "주택 85㎡ 초과"], ["other", "상가, 오피스텔, 토지"], ["farm", "농지"], ["", "세율 직접 입력"]];
  function bidDefaults(it) {
    const v = { ...Object.fromEntries(BID_FIELDS.map(([k, , d]) => [k, d])), taxKind: "home" };
    if (it) {
      if (it.market) v.sale = Math.round(it.market.median / 10000);
      v.taxKind = !Core.HOUSING.includes(it.type) || it.type === "오피스텔" ? "other" : it.bld > 85 ? "bighome" : "home";
      if (!it.bld) { v.repair = 0; v.evict = 0; }
      if (it.take) v.takeover = Math.round(it.take / 10000);
    }
    return v;
  }
  const bidParams = (v) => ({ ...Object.fromEntries(BID_FIELDS.map(([k]) => [k, (+v[k] || 0) * (MAN_FIELDS.includes(k) ? 10000 : 1)])), taxKind: v.taxKind });
  function bidForm(params) {
    const it = S.byId.get(params.get("item")), v = bidDefaults(it);
    if (params.get("takeover")) v.takeover = Math.round(+params.get("takeover") / 10000) || 0;
    return `${it ? `<p>${esc(it.name)}<br /><span class="sub num">최저입찰가 ${Core.won(it.min)}</span></p>` : `<p class="sub">되팔 가격과 남기고 싶은 금액을 넣으면 넘지 말아야 할 입찰가를 알려 드립니다.</p>`}
      <form data-form="bid" data-min="${it ? it.min : 0}" data-id="${it ? esc(it.id) : ""}"><div id="bid-result"></div><div class="grid"><label>물건 종류 (취득세)<select name="taxKind">${TAX_KINDS.map(([k, l]) => `<option value="${k}" ${k === v.taxKind ? "selected" : ""}>${l}</option>`).join("")}</select></label>${BID_FIELDS.map(([k, l]) => `<label ${k === "taxRate" ? "data-tax" : ""}>${l}<input name="${k}" type="number" inputmode="decimal" min="0" step="any" value="${esc(v[k])}" /></label>`).join("")}</div>
      <p class="note">남기고 싶은 돈과 목표 수익률을 둘 다 넣으면 둘 다 지키는 금액으로 계산합니다. 취득세는 1주택 개인 기준이며 지방교육세와 농어촌특별세를 더했습니다. 이미 집이 있거나 법인이면 훨씬 높아질 수 있으니 세율을 직접 넣어 주세요. 양도소득세와 보유세는 빠져 있습니다.</p></form>`;
  }
  function renderBid(form) {
    const p = bidParams(Object.fromEntries(new FormData(form))), box = $("bid-result"), min = +form.dataset.min;
    form.querySelector("[data-tax]").hidden = !!p.taxKind;
    if (!p.sale) { box.innerHTML = `<div class="result">예상 매도가를 넣으면 바로 계산합니다.</div>`; return; }
    const r = Core.bidCeiling(p), over = min && r.max < min, left = r.profitAt(r.max), cost = p.sale * (1 - p.sellRate / 100) - left;
    box.innerHTML = `<div class="result ${over || !r.max ? "bad" : ""}" role="status"><p class="sub">목표를 지키는 최대 입찰가</p><p class="big num">${r.max ? Core.won(r.max) : "입찰 불가"}</p>
      <p>${over || !r.max ? "이 조건에서는 최저가에 낙찰받아도 목표만큼 남지 않습니다. 이번에는 쉬는 편이 낫습니다." : "이 금액을 넘기면 목표보다 적게 남습니다."}</p>
      <dl class="facts num"><dt>본전이 되는 입찰가</dt><dd>${r.breakeven ? Core.won(r.breakeven) : "없음"}</dd>${min ? `<dt>최저가에 낙찰받을 때 남는 돈</dt><dd>${Core.signedWon(r.profitAt(min))}</dd>` : ""}
      ${r.max ? `<dt>상한에 낙찰받을 때 남는 돈</dt><dd>${Core.signedWon(left)} (${((left / cost) * 100).toFixed(1)}%)</dd><dt>필요한 현금</dt><dd>${Core.won(r.cash)}</dd><dt>취득세 등 (${+r.rate.toFixed(2)}%)</dt><dd>${Core.signedWon(r.tax)}</dd><dt>대출 이자</dt><dd>${Core.signedWon(r.interest)}</dd>` : ""}</dl></div>
      ${r.max && form.dataset.id ? `<p><button type="button" class="wide" data-act="cap" data-v="${esc(form.dataset.id)}" data-cap="${r.max}">${caps()[form.dataset.id] === r.max ? "내 상한으로 저장했습니다" : "이 금액을 내 상한으로 저장"}</button></p>${capText(S.byId.get(form.dataset.id), r.max)}` : ""}
      ${r.max ? `<details class="panel sens"><summary>예상이 빗나가면 상한이 얼마나 내려가나요?</summary>${sensHtml(p, min)}</details>` : ""}`;
  }
  function sensHtml(p, min) {
    const t = Core.sensitivity(p);
    return `<table class="dist num"><thead><tr><th scope="col">되파는 값</th>${t[0].cells.map((c) => `<th scope="col">${c.extra ? `+${Core.won(c.extra)}` : "그대로"}</th>`).join("")}</tr></thead><tbody>${t.map((r) => `<tr><th scope="row">${r.drop ? `${r.drop}% 하락` : "예상대로"}</th>${r.cells.map((c) => `<td class="${min && c.max < min ? "short" : ""}">${c.max ? Core.won(c.max) : "불가"}</td>`).join("")}</tr>`).join("")}</tbody></table>
      <p class="note">세로는 되파는 값, 가로는 더 드는 비용입니다. 칸마다 목표를 지키는 최대 입찰가를 적었습니다.${min ? " 빨간 칸은 지금 최저가보다 낮아 입찰하면 안 되는 경우입니다." : ""}</p>`;
  }

  // ── 직접 확인한 권리: 물건마다 이 기기에만 저장한다 ──
  const own = () => store.get("own", {});
  function applyOwn(it, all = own()) {
    if (!isCourt(it)) return;
    it.raw ??= { flags: it.flags, rights: it.rights, tenants: it.tenants, claimBy: it.claimBy, cost: it.cost };
    const mine = all[it.id] || {};
    Object.assign(it, { ...it.raw, take: 0, own: !!mine.rights, noted: !!(mine.rights || mine.notice) }, mine.rights && { rights: mine.rights, tenants: mine.tenants, claimBy: mine.claimBy, cost: mine.cost });
    const have = new Set(it.raw.flags.map((f) => f.title));
    it.flags = [...it.raw.flags, ...(mine.notice || []).filter((f) => !have.has(f.title))];
    try { Core.enrich(it); } catch (e) { console.warn("rights", it.id, String(e)); }
  }
  function saveOwn(id, patch) {
    const all = own(), live = Object.fromEntries(Object.entries(all).filter(([k]) => S.byId.has(k)));
    if (!store.set("own", { ...live, [id]: { ...live[id], ...patch } })) return false;
    applyOwn(S.byId.get(id));
    return true;
  }
  const pickItem = (params) => { const it = S.byId.get(params.get("item")); return it && isCourt(it) ? it : null; };
  const forItem = (it) => (it ? `<p>${esc(it.name)}<br /><span class="sub">${esc(it.mgmtNo)}</span></p>` : "");
  const val = (v) => (v ? esc(v) : "");
  const claimOpt = (c) => [["", "모름"], ["yes", "했음"], ["no", "안 했음"]].map(([k, l]) => `<option value="${k}" ${(c === true ? "yes" : c === false ? "no" : "") === k ? "selected" : ""}>${l}</option>`).join("");
  const tenantHtml = (t = {}, n = 1) => `<fieldset class="tenant"><legend>임차인 ${n}</legend><div class="grid">
      <label>보증금 (만원)<input type="number" name="deposit" min="0" inputmode="numeric" value="${t.deposit ? t.deposit / 10000 : ""}" /></label><label>전입일<input type="date" name="moveIn" value="${val(t.moveIn)}" /></label>
      <label>확정일자<input type="date" name="fixed" value="${val(t.fixed)}" /></label><label>배당요구<select name="claim">${claimOpt(t.claim)}</select></label>
      <label>배당요구한 날<input type="date" name="claimDate" value="${val(t.claimDate)}" /></label></div></fieldset>`;
  function registryForm(params) {
    const it = pickItem(params), mine = it && own()[it.id]?.rights ? own()[it.id] : null, ts = mine?.tenants?.length ? mine.tenants : [{}];
    return `${forItem(it)}<p class="sub">인터넷등기소에서 열람한 등기부 글을 복사해 붙여 넣으세요. 이 기기 안에서만 정리하며 어디로도 보내지 않습니다.</p>
      <p><a href="https://www.iros.go.kr" target="_blank" rel="noopener noreferrer">인터넷등기소 열기</a></p>
      <form data-form="registry" data-id="${it ? esc(it.id) : ""}"><label>등기부 글 (갑구와 을구)<textarea name="text" rows="7" spellcheck="false" placeholder="1 근저당권설정 2020년9월1일 제7777호 채권최고액 금420,000,000원"></textarea></label>
        ${mine ? `<p class="note">지난번에 저장한 권리 ${mine.rights.length}건과 비교해 달라진 점을 알려 드립니다. 비워 두면 저장한 권리로 다시 계산합니다.</p>` : `<details><summary>전에 열람한 등기부와 비교하기</summary><label>예전 등기부 글<textarea name="before" rows="5" spellcheck="false"></textarea></label></details>`}
        ${it ? "" : `<p><button type="button" class="text" data-act="reg-sample">예시 넣어 보기</button></p>`}
        <h2>임차인과 배당</h2><p class="sub">매각물건명세서를 보고 적어 주세요. 모르는 칸은 비워 두면 ‘확인 불가’로 알려 드립니다.</p>
        <div id="tenants">${ts.map((t, i) => tenantHtml(t, i + 1)).join("")}</div><p><button type="button" class="text" data-act="tenant-add">임차인 더 넣기</button></p>
        <div class="grid"><label>예상 낙찰가 (만원)<input type="number" name="bid" min="0" inputmode="numeric" value="${it ? Math.round(it.min / 10000) : ""}" /></label><label>배당요구 종기<input type="date" name="claimBy" value="${val(mine?.claimBy)}" /></label>
        ${it ? "" : `<label>지역<select name="sido"><option value="">선택 안 함</option>${Core.SIDO_KEYS.map((k) => `<option>${k}</option>`).join("")}</select></label><label>시군구<input name="sigungu" placeholder="예: 수원시" autocomplete="off" /></label>`}
        <label>경매 비용 (만원)<input type="number" name="cost" min="0" inputmode="numeric" value="${mine?.cost ? mine.cost / 10000 : ""}" /></label></div>
        ${it ? "" : `<label class="check"><input type="checkbox" name="home" checked />주택입니다 (소액임차인 우선변제 계산에 필요)</label>`}
        <button class="primary wide">정리하기</button></form><div id="registry-result" tabindex="-1"></div>`;
  }
  let draft = null; // 저장 버튼을 누르기 전의 계산 결과
  function renderRegistry(form) {
    const d = new FormData(form), box = $("registry-result"), it = S.byId.get(form.dataset.id), mine = it && own()[it.id]?.rights ? own()[it.id] : null;
    const man = (v) => (+v || 0) * 10000, text = d.get("text").trim(), all = (k) => d.getAll(k);
    const parsed = Core.parseRegistry(text).rights, rights = (text || !mine ? parsed : mine.rights).map(({ type, date, holder, amount }) => ({ type, date, holder, amount }));
    const before = mine ? mine.rights : Core.parseRegistry(d.get("before")).rights, diff = text && before.length ? Core.diffRights(before, rights) : null;
    const tenants = all("deposit").map((v, i) => ({ deposit: man(v), moveIn: all("moveIn")[i], fixed: all("fixed")[i], claim: { yes: true, no: false }[all("claim")[i]] ?? null, claimDate: all("claimDate")[i] }))
      .filter((t) => t.deposit || t.moveIn).map((t, i, l) => ({ ...t, name: l.length > 1 ? `임차인 ${i + 1}` : "임차인" }));
    const saved = { rights, tenants, claimBy: d.get("claimBy"), cost: man(d.get("cost")) }, bid = man(d.get("bid"));
    const target = { ...saved, sido: it ? it.sido : d.get("sido"), sigungu: it ? it.sigungu : d.get("sigungu").trim(), type: it ? it.type : d.has("home") ? "아파트" : "" };
    if (!rights.length) {
      draft = null;
      box.innerHTML = `<h2>권리를 찾지 못했습니다</h2><p>‘근저당권설정 2020년9월1일’처럼 권리 이름과 날짜가 함께 있는 글을 붙여 넣어 주세요.</p>`;
      return box.focus();
    }
    draft = it ? { id: it.id, patch: saved } : null;
    const line = (r) => `${r.date.replace(/-/g, ".")} ${r.type}${r.amount ? ` ${Core.won(r.amount)}` : ""}`;
    box.innerHTML = `${diff ? `<h2>전과 달라진 점</h2><div class="panel">${diff.added.length || diff.removed.length ? `<ul class="todo">${diff.added.map((r) => `<li><b class="short">새로 생김</b> ${esc(line(r))}</li>`).join("")}${diff.removed.map((r) => `<li><b>없어짐</b> ${esc(line(r))}</li>`).join("")}</ul>` : "<p>권리 이름, 날짜, 금액이 모두 같습니다.</p>"}</div>` : ""}
      ${verdictHtml(target, bid || 0)}
      <h2>권리 순서</h2>${rightsHtml(Core.analyzeRights(rights, tenants, saved.claimBy))}${bid ? `<h2>예상 배당표</h2><div class="panel">${distHtml(bid, target)}${saved.cost ? "" : `<p class="note">경매 비용은 넣지 않았습니다.</p>`}</div>` : ""}
      <p class="note">${text ? `글에서 찾은` : "저장해 둔"} 권리 ${rights.length}건입니다. 말소된 권리는 빼려고 했지만 빠지거나 잘못 읽은 것이 있을 수 있으니 원문과 대조하세요.</p>
      ${it ? `<button class="primary wide" data-act="own-save">이 물건에 저장하기</button><p class="note">날짜와 금액만 이 기기에 저장하고 붙여 넣은 글은 저장하지 않습니다.</p>` : ""}`;
    box.focus();
  }
  // 떠안을 것이 있는지 한 줄로 답하고 그 이유와 모자란 자료를 함께 보여 준다
  function verdictHtml(it, bid) {
    const v = Core.judge(it, bid, now()), list = (t, l) => (l.length ? `<h3>${t}</h3><ul class="todo">${l.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "");
    return `<div class="verdict ${v.state}" role="status"><p class="sub">낙찰자가 떠안을 것</p><p class="big">${Core.JUDGE_LABEL[v.state]}</p>${bid ? "" : `<p>예상 낙찰가를 넣지 않아 배당을 0원으로 보고 판단했습니다.</p>`}
      ${list("이유", v.reasons)}${list("더 확인할 것", v.missing)}</div>`;
  }
  const NOT_JUDGED = ["유치권과 법정지상권이 실제로 성립하는지", "특별매각조건과 법원의 최종 배당액", "세금, 임금처럼 등기부에 없는 우선 채권", "앞으로 팔릴 가격과 대출 승인 여부"];
  const notJudgedHtml = () => `<ul class="todo">${NOT_JUDGED.map((t) => `<li>${t}</li>`).join("")}</ul>`;

  function courtForm(params) {
    const it = pickItem(params);
    const extra = [["share", "지분 매각"], ["lien", "유치권 신고"], ["superficies", "법정지상권 가능성"], ["injunction", "선순위 가처분, 가등기"], ["farm", "농지"], ["resale", "재매각"]];
    return `${forItem(it)}<p class="sub">매각물건명세서의 글을 붙여 넣거나 내용을 골라 주시면 위험 순서대로 정리해 드립니다. 입력한 글은 전송하거나 저장하지 않습니다.</p>
      <p><a href="https://www.courtauction.go.kr" target="_blank" rel="noopener noreferrer">법원경매정보 열기</a></p>
      <form data-form="court" data-id="${it ? esc(it.id) : ""}"><label>명세서나 공고의 비고란 글<textarea name="notice" rows="5" spellcheck="false" placeholder="예: 대지권 미등기이며 최저매각가격에 대지권 가격이 포함됨"></textarea></label>
        <details><summary>글이 없으면 직접 고르기</summary><div class="grid">
        <label>임차인<select name="tenant"><option value="">모름</option><option value="yes">있음</option><option value="no">없음</option></select></label>
        <label>배당요구<select name="claim"><option value="">모름</option><option value="yes">했음</option><option value="no">안 했음</option></select></label>
        <label>임차인 전입일<input type="date" name="moveIn" /></label><label>말소기준권리일<input type="date" name="base" /></label>
        <label>보증금 (만원)<input type="number" name="deposit" min="0" inputmode="numeric" /></label></div>
        ${extra.map(([k, l]) => `<label class="check"><input type="checkbox" name="extra" value="${k}" />${l}</label>`).join("")}</details>
        <button class="primary wide">점검하기</button></form><div id="court-result" tabindex="-1"></div>`;
  }
  function renderCourt(form) {
    const d = new FormData(form), scan = Core.scanNotice(d.get("notice")), it = S.byId.get(form.dataset.id);
    const r = Core.checkManual({
      tenant: d.get("tenant"), claim: d.get("claim"), moveIn: d.get("moveIn"), base: d.get("base"),
      deposit: (+d.get("deposit") || 0) * 10000, extra: d.getAll("extra"),
    });
    const flags = [...scan.flags, ...r.flags].sort((a, b) => (a.level !== "high") - (b.level !== "high"));
    // 붙여 넣은 글에는 이름이 섞일 수 있어 저장할 때는 원문 조각을 뺀다
    draft = it && scan.flags.length ? { id: it.id, patch: { notice: scan.flags.map((f) => ({ ...f, evidence: "직접 붙여 넣은 명세서 글" })) } } : null;
    const box = $("court-result");
    box.innerHTML = `<h2>점검 결과</h2>${flags.length ? `<ul class="list">${flags.map(flagHtml).join("")}</ul>` : `<div class="panel"><p>입력한 내용에서는 위험 신호를 찾지 못했습니다. 안전하다는 뜻은 아닙니다.</p></div>`}
      ${scan.none.length ? `<p class="note">글에 ‘없음’으로 적힌 것: ${scan.none.join(", ")}</p>` : ""}
      ${draft ? `<p><button class="primary wide" data-act="own-save">찾은 위험을 이 물건에 저장하기</button></p>` : ""}
      <h2>입찰 전에 할 일</h2><div class="panel"><ul class="todo">${r.todo.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></div>
      <p><a class="btn wide" href="#/calc?tab=registry${it ? `&item=${encodeURIComponent(it.id)}` : ""}">임차인과 배당까지 계산하기</a></p>
      <p><a class="btn wide" href="#/calc${r.takeover ? `?takeover=${r.takeover}` : it ? `?item=${encodeURIComponent(it.id)}` : ""}">입찰 상한 계산하기</a></p>
      <p class="note">입력값만으로 정리한 참고 정보이며 법률 자문이 아닙니다.</p>`;
    box.focus();
  }

  // ── 비서 화면 ──
  const stepOf = (it) => Core.nextStep(it, { cap: caps()[it.id], done: store.get("prep", {})[it.id] || [], stats: S.stats }, now());
  const NEWS = {
    drop: (e) => [`최저가가 ${Core.won(e.from)}에서 ${Core.won(e.to)}으로 내려갔습니다.`, "입찰 상한과 비교해 보세요."],
    rise: (e) => [`최저가가 ${Core.won(e.from)}에서 ${Core.won(e.to)}으로 올랐습니다.`, "공고가 바뀌었을 수 있으니 원문을 확인하세요."],
    date: (e) => [`입찰일이 ${fmtDt(e.from).slice(5)}에서 ${fmtDt(e.to).slice(5)}으로 바뀌었습니다.`, "일정과 준비 순서를 다시 확인하세요."],
    cap: (e) => [`최저가 ${Core.won(e.to)}이 내 상한 ${Core.won(e.cap)} 안으로 들어왔습니다.`, "기다리던 때입니다. 권리와 현장을 확인하세요."],
    risk: (e) => [`새 위험 신호: ${e.titles.join(", ")}`, "입찰 전에 이유를 확인하세요."],
    vanished: () => ["입찰일 전에 목록에서 빠졌습니다.", "취하나 변경일 수 있습니다. 사건번호로 원문을 확인하세요."],
    ended: () => ["입찰일이 지났습니다.", "팔렸는지, 유찰됐는지 원문에서 결과를 확인하세요."],
    back: () => ["목록에 다시 나왔습니다.", "가격과 입찰일이 바뀌었는지 확인하세요."],
  };
  function briefHtml(fav) {
    const news = store.get("news", []).filter((e) => NEWS[e.kind]);
    if (!news.length && !fav.length) return "";
    const link = (id, name) => (S.byId.has(id) ? `<a href="#/item/${encodeURIComponent(id)}">${esc(name)}</a>` : `<b>${esc(name)}</b>`);
    return `<section class="report brief"><h2>오늘의 보고</h2>
      ${[...new Set(news.map((e) => e.id))].slice(0, 5).map((id) => { const mine = news.filter((e) => e.id === id); return `<div class="event num">${link(id, mine[0].name)}${mine.slice(0, 4).map((e) => { const [what, todo] = NEWS[e.kind](e); return `<p><b>${esc(what)}</b> ${esc(todo)}</p>`; }).join("")}</div>`; }).join("") || `<p class="sub">관심 물건 ${fav.length}개를 확인했습니다. 달라진 점은 없습니다.</p>`}
      ${news.length ? `<p><button class="text" data-act="news-clear">확인했습니다</button></p>` : ""}
      ${fav.length ? `<h3>물건마다 지금 할 일</h3><ul class="todo">${fav.slice(0, 4).map((i) => `<li>${link(i.id, i.name)}: ${esc(stepOf(i).text)}</li>`).join("")}</ul>` : ""}</section>`;
  }
  // 추천 전에 지역, 종류, 예산을 묻는다. 고른 값은 이 기기에만 남는다
  function wishHtml() {
    const w = store.get("wish", {}), sel = (name, label, list) => `<select class="chip ${w[name] ? "on" : ""}" data-wish="${name}" aria-label="${label}"><option value="">${label}</option>${list.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(w[name] || "") ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>`;
    const cond = { exclude: [], sido: w.sido, type: w.type, maxPrice: +w.max || undefined }, set = w.sido || w.type || w.max;
    const hits = S.items.filter((i) => Core.matches(i, cond, now()));
    return `<p>${set ? "고른 조건 안에서만 추천합니다." : "원하는 지역과 예산을 고르면 그 안에서만 추천합니다. 지금은 전국에서 골랐습니다."}</p>
      <div class="chips wish" role="group" aria-label="추천 조건">${sel("sido", "지역", Core.SIDO_KEYS.map((v) => [v, v]))}${sel("type", "종류", [["주택", "주거용 전체"], ...types().map((v) => [v, v])])}${sel("max", "예산", [0.5, 1, 2, 3, 5, 10].map((e) => [e * 1e8, `${Core.won(e * 1e8)} 이하`]))}</div>
      ${hits.length ? pickHtml(hits, +w.max || 0) : `<p class="empty">이 조건에 맞는 물건이 없습니다.</p>`}
      <p class="note">위험 표시와 통계 평균만 비교했습니다. 권리는 아직 확인하지 않았습니다.</p>`;
  }
  function pickHtml(items, budget = 0) {
    if (!items.length) return "";
    const r = Core.shortlist(items, S.stats, now(), { budget }), n = r.skipped.reduce((s, [, c]) => s + c, 0);
    return `<h4>먼저 볼 후보</h4>${r.picks.length ? `<ol class="picks num">${r.picks.map((p) => { const it = S.byId.get(p.id); return `<li><a href="#/item/${encodeURIComponent(p.id)}">${esc(it.name)}</a><span class="sub">${Core.won(it.min)}, ${due(it)}</span>${p.why.map((w) => `<p>${esc(w)}</p>`).join("")}</li>`; }).join("")}</ol>` : `<p>지금은 권할 만한 물건이 없습니다.</p>`}
      ${n ? `<details><summary>후보에서 뺀 ${n.toLocaleString()}건과 이유</summary><ul class="todo num">${r.skipped.map(([w, c]) => `<li>${esc(w)}: ${c.toLocaleString()}건</li>`).join("")}</ul></details>` : ""}`;
  }
  function capText(it, cap) {
    if (!it || !isCourt(it) || it.min <= cap) return "";
    const n = Core.roundsTo(it, cap, S.stats);
    return `<p class="note">${n ? `지금 최저가는 상한보다 높습니다. 앞으로 ${n}번 유찰되면 상한 안으로 들어옵니다. 저장해 두면 그때 알려 드립니다.` : "유찰이 계속돼도 상한까지 내려올지 계산하기 어렵습니다."}</p>`;
  }
  const md = (d) => `${+d.slice(5, 7)}월 ${+d.slice(8, 10)}일`;
  function foreHtml(it) {
    const f = Core.forecast(it, S.stats), p = S.stats?.period, cap = caps()[it.id];
    if (!f) return "";
    const pct = (v) => `${(v * 100).toFixed(1)}%`;
    return `<h2 id="s-fore" tabindex="-1">예상 낙찰가</h2><div class="panel">${f.few ? `<p><b>사례 부족</b></p><p>비슷한 물건의 매각 사례가 적어 예상하지 않습니다.</p>` : `<p class="sub">${f.capped ? "지난 회차 최저가를 넘지 않게 낮춘 값" : "통계 평균으로 계산한 값"}</p><p class="big num">약 ${Core.won(f.mean)}</p>
        ${f.odd.length ? `<p class="short">이 물건에는 맞지 않을 수 있습니다: ${esc(f.odd.join(", "))}</p>` : f.early ? `<p>최저가가 평균 낙찰가보다 높습니다. 이번에는 유찰될 수 있습니다.</p>` : ""}
        ${f.capped ? `<p>통계 평균으로는 약 ${Core.won(f.avg)}이지만, 지난 회차 최저가 약 ${Core.won(f.last)}에 산 사람이 없어 그 값으로 낮췄습니다.</p>` : ""}
        <dl class="facts num"><dt>${esc(f.area)} ${esc(it.type)} 평균 낙찰가율</dt><dd>${pct(f.rate)}</dd><dt>근거가 된 매각</dt><dd>${f.sold.toLocaleString()}건</dd><dt>한 번 입찰에 팔리는 비율</dt><dd>${pct(f.sellRate)}</dd></dl>`}
      ${f.next ? `<h3>이번에 유찰되면</h3><dl class="facts num"><dt>다음 최저가 (예상)</dt><dd>${Core.won(f.next.min)}</dd><dt>다음 기일 (대략)</dt><dd>${md(f.next.from)}~${md(f.next.to)}</dd></dl>` : ""}
      ${cap ? `<p>내 상한은 ${Core.won(cap)}입니다. ${it.min <= cap ? "최저가가 상한 안에 있습니다." : ""}</p>${capText(it, cap)}` : ""}
      <p class="note">${p ? `대한민국 법원 법원경매정보의 ${p.map((x) => `${x.slice(0, 4)}.${x.slice(4)}`).join("~")} 매각통계 기준입니다. ` : ""}평균일 뿐이라 층, 상태, 권리에 따라 크게 다릅니다. 다음 기일은 보통 4~6주 뒤로 가정한 것으로, 실제 날짜는 법원이 정합니다.</p></div>`;
  }
  function docsHtml(it) {
    const d = Core.docDates(it), day = Core.today(now()), open = (at) => (at <= day ? `<b>볼 수 있는 기간</b>` : `${md(at)}부터`);
    return `<h2 id="s-docs" tabindex="-1">법원 서류</h2><div class="panel"><dl class="facts num"><dt>매각물건명세서</dt><dd>${open(d.spec)}</dd><dt>현황조사서</dt><dd>${open(d.survey)}</dd><dt>감정평가서</dt><dd>${open(d.survey)}</dd></dl>
      <ol class="todo"><li>사건번호를 복사합니다.</li><li>법원경매정보의 경매사건검색에 붙여 넣고 물건을 엽니다.</li><li>명세서의 비고란 글을 복사해 아래 점검에 붙여 넣습니다.</li></ol>
      <div class="row"><button data-act="copy" data-v="${esc(it.mgmtNo)}" data-name="사건번호">사건번호 복사</button><a class="btn" href="https://www.courtauction.go.kr" target="_blank" rel="noopener noreferrer">법원경매정보 열기</a><a class="btn" href="#/calc?tab=court&item=${encodeURIComponent(it.id)}">명세서 글 점검</a></div>
      <p class="note">서류에는 임차인 이름 같은 개인정보가 있어 앱에 복사해 두지 않고 법원 원문으로 안내합니다.</p></div>`;
  }

  // ── 입찰 전 리포트 ──
  const foreRow = (it) => { const f = Core.forecast(it, S.stats); return !f ? "" : f.few ? "사례 부족" : `약 ${Core.won(f.mean)}${f.odd.length ? " (맞지 않을 수 있음)" : ""}`; };
  function reportPage(it) {
    const court = isCourt(it), v = bidDefaults(it), p = bidParams(v), c = p.sale ? Core.bidCeiling(p) : null, r = Core.ratio(it), id = encodeURIComponent(it.id);
    const row = (t, d) => `<dt>${t}</dt><dd>${d}</dd>`;
    return `<article id="paper"><p class="sub">입찰 전 점검표, ${Core.today(now()).replace(/-/g, ".")} 정리${S.meta.mode === "sample" ? ", 화면 확인용 예시 물건" : ""}</p><h1>${esc(it.name)}</h1>
        <p class="sub">${esc([it.sido, it.sigungu, it.dong].filter(Boolean).join(" "))}, ${court ? "사건번호" : "관리번호"} ${esc(it.mgmtNo)}</p>
        ${court ? verdictHtml(it, it.min) : ""}
        <h2>가격</h2><dl class="facts num">${row("감정가", Core.won(it.appraisal))}${row("최저가", `${Core.won(it.min)}${r === null ? "" : ` (${Math.round(r * 100)}%)`}`)}${it.take ? row("떠안을 보증금 (예상)", Core.won(it.take)) : ""}
          ${row(court ? "매각기일" : "입찰 마감", fmtDt(it.end))}${it.market ? row(`최근 ${it.market.months}개월 실거래 중앙값`, Core.won(it.market.median)) : ""}
          ${court && foreRow(it) ? row("예상 낙찰가 (통계 평균)", foreRow(it)) : ""}${caps()[it.id] ? row("저장한 내 상한", `<b>${Core.won(caps()[it.id])}</b>`) : ""}
          ${c ? row("최대 입찰가 (기본 조건)", c.max ? `<b>${Core.won(c.max)}</b>` : "<b>입찰 불가</b>") : ""}</dl>
        <p class="note">${c ? `실거래 중앙값에 되팔아 ${Core.won(p.profit)}을 남기고, 수리비 ${Core.signedWon(p.repair)}, 명도비 ${Core.signedWon(p.evict)}, 대출 ${v.ltv}%에 금리 ${v.interest}%로 ${v.months}개월을 가정했습니다.` : "비교할 실거래가 부족해 최대 입찰가는 계산하지 않았습니다."}</p>
        <h2>위험 신호 ${it.flags.length}개</h2>${it.flags.length ? `<ul class="todo">${it.flags.map((f) => `<li><b class="${f.level === "high" ? "short" : ""}">${esc(f.title)}</b> ${esc(f.why)}</li>`).join("")}</ul>` : "<p>받은 자료에서는 찾지 못했습니다. 안전하다는 뜻은 아닙니다.</p>"}
        ${court && it.rights ? `<h2>권리 순서</h2>${rightsHtml(Core.analyzeRights(it.rights, it.tenants, it.claimBy))}<h2>최저가에 낙찰될 때 배당</h2>${distHtml(it.min, it)}` : ""}
        ${it.unknowns.length ? `<h2>아직 모르는 것</h2><ul class="todo">${it.unknowns.map((u) => `<li>${esc(u)}</li>`).join("")}</ul>` : ""}
        <h2>이 앱이 판단하지 않는 것</h2>${notJudgedHtml()}
        <p class="note">공개 자료와 직접 입력한 내용을 정리한 참고 정보이며 법률 자문이나 투자 권유가 아닙니다.</p></article>
      <div class="actions noprint"><button class="primary" data-act="print">인쇄 또는 PDF 저장</button><button data-act="copy-report">글로 복사</button></div>
      <p class="noprint"><a href="#/item/${id}">물건 화면으로 돌아가기</a></p>`;
  }
  // 목록을 엑셀에 붙일 수 있는 표로 만든다
  function tableOf(items) {
    const rank = Core.rankRisk(items, now());
    return [["구분", "종류", "이름", "주소", "감정가", "최저가", "감정가 대비(%)", "유찰", "떠안을 돈(예상)", "실거래 중앙값", "위험", "위험 낮은 순위", "입찰일", "번호"],
      ...items.map((i) => [isCourt(i) ? "법원경매" : "공매", i.type, i.name, [i.sido, i.sigungu, i.dong].filter(Boolean).join(" "), i.appraisal || "", i.min || "", Core.ratio(i) === null ? "" : Math.round(Core.ratio(i) * 100), i.fail,
        isCourt(i) && !i.rights ? "확인 전" : i.take || 0, i.market?.median || "", Core.RISK_LABEL[Core.riskLevel(i)], rank.get(i.id) ?? "확인 불가", i.end.replace("T", " "), i.mgmtNo])];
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
    view.innerHTML = !S.meta && !["calc", "more", "guide"].includes(name)
      ? `<h1>물건을 불러오지 못했습니다</h1><p>인터넷 연결을 확인하고 다시 시도하세요. 계산은 연결 없이도 쓸 수 있습니다.</p><button class="primary" data-act="reload">다시 시도</button>`
      : views[name](r.params, r.id);
    const tab = ["item", "map", "calendar", "compare", "guide", "report"].includes(name) ? "find" : name;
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
  function copyText(text, done) {
    const fail = () => toast("복사하지 못했습니다. 다시 눌러 주세요.");
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(() => toast(done), fail); else fail();
  }
  const acts = {
    more() { S.find.shown += PAGE; render(); },
    async reload() { await loadData(); showBanner(); render(); },
    fav(id) {
      const list = favs(), on = !list.includes(id);
      if (!store.set("favs", on ? [...list, id] : list.filter((x) => x !== id))) return;
      render();
      const it = S.byId.get(id), tr = store.get("trace", {});
      if (on) tr[id] = Core.trace(it); else delete tr[id];
      store.set("trace", tr);
      if (on && window.NativeApp) {
        window.NativeApp.remind(it, leads()).then((ok) => toast(ok ? "관심 물건에 저장하고 입찰 알림을 예약했습니다." : "관심 물건에 저장했습니다."));
      } else { window.NativeApp?.unremind(id); toast(on ? "관심 물건에 저장했습니다." : "관심 물건에서 뺐습니다."); }
    },
    cap(id, el) {
      if (!store.set("caps", { ...Object.fromEntries(Object.entries(caps()).filter(([k]) => S.byId.has(k))), [id]: +el.dataset.cap })) return;
      if (favs().includes(id)) toast("내 상한으로 저장했습니다.");
      else { acts.fav(id); toast("내 상한으로 저장하고 관심 물건에 넣었습니다."); }
      renderBid(view.querySelector('[data-form="bid"]') || el.closest("form"));
    },
    "news-clear"() { store.set("news", []); render(); },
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
    copy(v, el) {
      const what = el.dataset.name, fail = () => toast(`${what}: ${v}`);
      if (navigator.clipboard) navigator.clipboard.writeText(v).then(() => toast(`${what} 복사를 마쳤습니다.`), fail); else fail();
    },
    jump(v) { const h = $(`s-${v}`); h.scrollIntoView(); h.focus({ preventScroll: true }); },
    large(_, el) { store.set("large", el.checked); applySize(); },
    prep(_, el) {
      const all = store.get("prep", {}), id = el.dataset.v, set = new Set(all[id] || []);
      if (el.checked) set.add(+el.value); else set.delete(+el.value);
      const live = Object.fromEntries(Object.entries(all).filter(([k]) => S.byId.has(k)));
      store.set("prep", { ...live, [id]: [...set] });
      el.closest(".panel").querySelector("[data-prep-count]").textContent = `${el.closest(".panel").querySelectorAll("[data-act=prep]").length}개 중 ${set.size}개 확인`;
    },
    "reg-sample"() {
      const f = view.querySelector('[data-form="registry"]').elements;
      f.text.value = "【 갑 구 】\n3 소유권이전 2019년3월2일 제1234호 매매\n4 가압류 2023년5월19일 제5555호 청구금액 금38,000,000원\n5 임의경매개시결정 2025년1월8일 제100호\n【 을 구 】\n1 근저당권설정 2020년9월1일 제7777호 채권최고액 금240,000,000원";
      f.bid.value = 40000; f.sido.value = "경기"; f.sigungu.value = "수원시"; f.deposit.value = 25000; f.moveIn.value = f.fixed.value = "2020-05-29"; f.claim.value = "yes"; f.claimDate.value = "2025-02-20"; f.claimBy.value = "2025-04-01";
      renderRegistry(view.querySelector('[data-form="registry"]'));
    },
    "tenant-add"() { const box = $("tenants"); box.insertAdjacentHTML("beforeend", tenantHtml({}, box.children.length + 1)); box.lastElementChild.querySelector("input").focus(); },
    "own-save"() {
      if (!draft || !saveOwn(draft.id, draft.patch)) return;
      location.hash = `#/item/${encodeURIComponent(draft.id)}`; draft = null;
      toast("이 물건에 저장했습니다. 위험 표시와 비교에도 반영됩니다.");
    },
    "own-del"(id) {
      if (!confirm("이 물건에 저장한 권리 내용을 지울까요?")) return;
      const all = own(); delete all[id];
      if (store.set("own", all)) { applyOwn(S.byId.get(id)); render(); toast("저장한 내용을 지웠습니다."); }
    },
    async print() { if (window.NativeApp) { if (!(await window.NativeApp.print())) toast("이 기기에서는 인쇄를 열 수 없습니다. 글로 복사를 써 주세요."); } else window.print(); },
    "copy-report"() { copyText($("paper").innerText, "리포트를 복사했습니다. 메모나 메신저에 붙여 넣으세요."); },
    table(from) {
      const pick = from === "favs" ? favs().map((id) => S.byId.get(id)).filter(Boolean) : S.items.filter((i) => Core.matches(i, criteria(S.find.params).cond, now()));
      const list = pick.sort(Core.SORTS[from === "favs" ? "end" : S.find.sort].fn);
      copyText(Core.toCsv(tableOf(list), "\t"), `${list.length.toLocaleString()}건을 표로 복사했습니다. 엑셀에 붙여 넣으세요.`);
    },
    async lead(_, el) {
      const set = new Set(leads()); if (el.checked) set.add(+el.value); else set.delete(+el.value);
      store.set("leads", [...set]);
      const its = favs().map((id) => S.byId.get(id)).filter(Boolean);
      for (const it of its) await window.NativeApp.remind(it, leads());
      toast(its.length ? `관심 물건 ${its.length}개의 알림 시점을 바꿨습니다.` : "다음에 저장하는 물건부터 적용합니다.");
    },
    async daily(_, el) {
      const ok = await window.NativeApp.setDaily(el.checked);
      if (!ok && el.checked) { el.checked = false; toast("기기 설정에서 알림을 허용해 주세요."); }
      store.set("daily", el.checked);
    },
    wipe() {
      if (!confirm("관심 물건과 맡긴 조건을 모두 지울까요? 되돌릴 수 없습니다.")) return;
      Object.keys(localStorage).filter((k) => k.startsWith("agent:")).forEach((k) => localStorage.removeItem(k));
      window.NativeApp?.clearAll(); window.caches?.delete(LAST); applySize(); render(); toast("모두 지웠습니다.");
    },
  };
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]");
    if (b && b.type !== "checkbox") acts[b.dataset.act]?.(b.dataset.v, b);
  });
  document.addEventListener("change", (e) => {
    const t = e.target;
    if (t.matches("[data-sort]")) { S.find.sort = t.value; S.find.shown = PAGE; render(); view.querySelector("[data-sort]")?.focus(); }
    if (t.matches("[data-wish]")) {
      const k = t.dataset.wish;
      store.set("wish", { ...store.get("wish", {}), [k]: t.value });
      render(); view.querySelector(`[data-wish="${k}"]`)?.focus();
    }
    if (t.matches("[data-filter]")) {
      const h = parseHash(), base = h.name === "find" ? S.find.params : h.params, patch = { [t.name]: t.value };
      if (t.name === "sido") patch.area = "";
      if (h.name === "calendar") patch.d = null;
      S.focus = t.name;
      location.hash = `#/${h.name}?${query(base, patch)}`;
    }
  });
  document.addEventListener("change", (e) => { if (e.target.matches("input[type=checkbox][data-act]")) acts[e.target.dataset.act]?.(null, e.target); });
  document.addEventListener("input", (e) => { 
    const f = e.target.closest('[data-form="bid"]'), d = e.target.closest('[data-form="dist"]');
    if (f) renderBid(f);
    if (d) d.querySelector("[data-out]").innerHTML = distHtml((+d.elements.bid.value || 0) * 10000, S.byId.get(d.dataset.id));
  });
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
    else if (f.dataset.form === "registry") renderRegistry(f);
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
    b.textContent = m?.mode === "sample" ? "예시 물건입니다. 실제 물건이 아닙니다."
      : "물건 정보가 이틀 넘게 갱신되지 않았습니다. 원문을 확인하세요.";
  }
  window.addEventListener("hashchange", render);
  // 앱을 닫지 않고 다시 열어도 새 자료와 비교한다. 입력 중인 계산 화면은 다시 그리지 않는다
  document.addEventListener("visibilitychange", async () => {
    if (document.hidden || Date.now() - loadedAt < 30 * 60e3) return;
    await loadData(); showBanner();
    if (parseHash().name !== "calc" && !view.contains(document.activeElement)) render();
    else $("mission-dot").hidden = !missions().some((m) => m.unread);
  });
  function applySize() { document.documentElement.classList.toggle("large", store.get("large", false)); }
  applySize();
  loadData().then(() => { showBanner(); render(); });
})();
