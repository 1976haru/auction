// 설치하지 않고 눌러 보는 비공개 미리보기용 묶음: node scripts/build-preview.mjs → mobile/www-preview
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), ".."), docs = join(root, "..", "docs"), out = join(root, "www-preview");
await rm(out, { recursive: true, force: true });
await cp(join(docs, "app"), join(out, "app"), { recursive: true });
await cp(join(docs, "home"), join(out, "home"), { recursive: true });
await cp(join(root, "scripts", "preview.html"), join(out, "index.html"));
const edit = async (f, fn) => { const p = join(out, f); await writeFile(p, fn(await readFile(p, "utf8"))); };
// 미리보기 서버가 자체 보안 정책을 쓰고, 폴더 주소만으로는 index.html 을 열어 주지 않는다
const page = (s) => s.replace(/\s*<meta http-equiv="Content-Security-Policy"[^>]*>/, "").replaceAll('"../app/"', '"../app/index.html"').replaceAll('"../app/#', '"../app/index.html#');
await edit("app/index.html", page);
await edit("home/index.html", page);
await edit("home/home.js", (s) => s.replace("`../app/#", "`../app/index.html#"));
await edit("app/app.js", (s) => s.replace('CFG.homeUrl || "../home/"', '"../home/index.html"'));
await edit("app/config.js", (s) => `${s}
// 미리보기 틀에서는 확인 창과 기기 저장소가 막힐 수 있다
window.confirm = () => true;
try { localStorage.setItem("t", "1"); localStorage.removeItem("t"); } catch {
  const m = {};
  const api = { getItem: (k) => m[k] ?? null, setItem: (k, v) => { m[k] = String(v); }, removeItem: (k) => { delete m[k]; } };
  Object.entries(api).forEach(([k, v]) => Object.defineProperty(m, k, { value: v }));
  Object.defineProperty(window, "localStorage", { value: m });
}
`);
console.log(out);
