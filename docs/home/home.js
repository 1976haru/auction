"use strict";
document.getElementById("ask").addEventListener("submit", (e) => {
  e.preventDefault();
  location.href = `../app/#/find?q=${encodeURIComponent(document.getElementById("q").value.trim())}`;
});
// 예시 자료로 시험 중인지, 실제 자료라면 몇 건인지 있는 그대로 알린다
fetch("../app/data/meta.json", { cache: "no-cache" }).then((r) => (r.ok ? r.json() : Promise.reject())).then((m) => {
  const s = document.getElementById("status");
  s.textContent = m.mode === "live"
    ? `${m.generatedAt.slice(0, 10).replace(/-/g, ".")} 기준 공매 물건 ${m.count.toLocaleString()}건`
    : "지금은 시험 운영 중이라 가상의 예시 물건이 나옵니다.";
  s.hidden = false;
}).catch(() => {});
