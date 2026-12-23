// 이 컴퓨터에 받아 둔 실제 법원 물건으로 사이트를 만든다: node mobile/scripts/build-site.mjs → mobile/www-site (git 에 올리지 않음)
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), ".."), repo = join(root, ".."), out = join(root, "www-site");
const src = JSON.parse(await readFile(join(repo, "data", "court", "all.json"), "utf8"));
if (src.mode !== "live" || !src.items?.length) throw new Error("실제 물건 자료가 없습니다.");

await rm(out, { recursive: true, force: true });
await cp(join(repo, "docs", "app"), out, { recursive: true });
await cp(join(repo, "docs", "home"), join(out, "home"), { recursive: true });

// 모든 물건에 같은 값과 되풀이되는 글은 한 번만 적는다
const texts = [], seen = new Map();
const ref = (v) => { const k = JSON.stringify(v); if (!seen.has(k)) { seen.set(k, texts.length); texts.push(v); } return seen.get(k); };
const same = ["src", "kind", "status", "thumb", "market"].filter((k) => src.items.every((i) => i[k] === src.items[0][k]));
const base = Object.fromEntries(same.map((k) => [k, src.items[0][k]]));
const items = src.items.map(({ flags, unknowns, start, ...i }) => {
  same.forEach((k) => delete i[k]);
  return { ...i, ...(start !== i.end && { start }), f: flags.map(ref), u: ref(unknowns) };
});
const { items: _, ...head } = src;
await writeFile(join(out, "data", "listings.json"), JSON.stringify({ ...head, base, texts, items }));
await writeFile(join(out, "data", "meta.json"), JSON.stringify({ mode: "live", generatedAt: src.generatedAt, count: items.length }));

const edit = async (f, fn) => { const p = join(out, f); await writeFile(p, fn(await readFile(p, "utf8"))); };
const page = (s) => s.replace(/\s*<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replaceAll('"../app/"', '"../index.html"').replaceAll('"../app/#', '"../index.html#');
await edit("index.html", page);
await edit("home/index.html", page);
await edit("home/home.js", (s) => s.replace("`../app/#", "`../index.html#").replace("../app/data/", "../data/"));
// 비공개 주소의 틀에서는 확인 창과 기기 저장소가 막힐 수 있다
await edit("config.js", (s) => `${s}
window.APP_CONFIG.homeUrl = "home/index.html";
window.confirm = () => true;
try { localStorage.setItem("t", "1"); localStorage.removeItem("t"); } catch {
  const m = {};
  Object.defineProperty(window, "localStorage", { value: { getItem: (k) => m[k] ?? null, setItem: (k, v) => { m[k] = String(v); }, removeItem: (k) => { delete m[k]; } } });
}
`);
console.log(`${out} 물건 ${items.length}건, ${src.generatedAt} 기준`);
