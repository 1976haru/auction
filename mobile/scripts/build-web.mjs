// docs/app → mobile/www 복사 + 네이티브 모듈 묶기.
// --release: 출시하면 안 되는 상태(가상 물건, 테스트 광고, 미완성 방침)를 거부한다.
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "..", "docs", "app");
const out = join(root, "www");
const release = process.argv.includes("--release");
const cfg = JSON.parse(await readFile(join(root, "app.config.json"), "utf8"));
const TEST_PUBLISHER = "ca-app-pub-3940256099942544";

const data = JSON.parse(await readFile(join(src, "data", "listings.json"), "utf8"));
if (release) {
  const problems = [];
  if (data.mode !== "live") problems.push("물건 데이터가 가상(sample)입니다. scripts/export_app_data.py 를 실데이터로 실행하세요.");
  if (cfg.ads && `${cfg.admobAppId}${cfg.admobBannerId}`.includes(TEST_PUBLISHER)) problems.push("광고 ID 가 Google 테스트용입니다. app.config.json 에 본인 AdMob ID 를 넣으세요.");
  if ((await readFile(join(src, "privacy.html"), "utf8")).includes("[출시 전 입력")) problems.push("개인정보 처리방침의 운영자 정보가 비어 있습니다.");
  if (problems.length) {
    console.error("출시 빌드를 중단했습니다.\n- " + problems.join("\n- "));
    process.exit(1);
  }
}

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await cp(src, out, { recursive: true });

await build({
  entryPoints: [join(root, "src", "native.js")], outfile: join(out, "native.js"),
  bundle: true, minify: true, format: "iife", target: "chrome111",
});

const base = await readFile(join(src, "config.js"), "utf8");
await writeFile(join(out, "config.js"),
  `${base}\nObject.assign(window.APP_CONFIG, ${JSON.stringify({ ads: cfg.ads, admobBannerId: cfg.admobBannerId, contact: cfg.contact })});\n`);

let html = await readFile(join(out, "index.html"), "utf8");
const swap = (a, b) => { if (!html.includes(a)) throw new Error(`index.html 에서 찾을 수 없음: ${a}`); html = html.replace(a, b); };
swap('<script src="app.js"></script>', '<script src="native.js"></script>\n  <script src="app.js"></script>');
// 구형 WebView 에서는 Capacitor 가 브리지를 인라인 스크립트로 넣는다
swap("default-src 'self';", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline';");
await writeFile(join(out, "index.html"), html);

// build.gradle 은 이 표시가 있을 때만 출시용 서명을 한다
if (release) await writeFile(join(out, "release.json"), JSON.stringify({ generatedAt: data.generatedAt }));

// AdMob 앱 ID 는 매니페스트가 참조하는 문자열 리소스로 전달
const values = join(root, "android", "app", "src", "main", "res", "values");
try {
  await writeFile(join(values, "admob.xml"),
    `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <string name="admob_app_id" translatable="false">${cfg.admobAppId}</string>\n</resources>\n`);
} catch { console.warn("android 폴더가 아직 없어 광고 앱 ID 를 쓰지 않았습니다."); }
console.log(`www 준비 완료 (${release ? "출시" : "개발"}용, 물건 ${data.items.length}건, mode=${data.mode})`);
