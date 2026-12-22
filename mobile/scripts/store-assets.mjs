// 스토어 등록 이미지와 소개 화면용 캡처를 만든다: npm run store
// 지금 docs/app/data/listings.json 에 있는 물건으로 찍으므로 실데이터로 바꾼 뒤 다시 실행해야 한다.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const mobile = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(mobile, "..");
const chrome = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/google-chrome"].find((p) => p && existsSync(p));
if (!chrome) throw new Error("Chrome 을 찾지 못했습니다. CHROME_PATH 를 지정하세요.");

// 이 컴퓨터에서만 열리고, 앱 화면과 스토어 원본 폴더만 내준다
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png" };
const ALLOWED = [join(repo, "docs", "app"), join(mobile, "store", "src")];
const server = createServer(async (req, res) => {
  const file = normalize(join(repo, decodeURIComponent(new URL(req.url, "http://x").pathname)));
  if (!ALLOWED.some((d) => file.startsWith(d + sep))) { res.writeHead(404).end(); return; }
  try { const body = await readFile(file); res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(body); }
  catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const profile = await mkdtemp(join(tmpdir(), "store-shot-"));

// 창 크기 대신 화면 크기를 직접 정하려고 Chrome 디버깅 연결을 쓴다 (헤드리스 창은 내용 영역이 더 작다)
const browser = spawn(chrome, ["--headless=new", "--disable-gpu", "--no-first-run", "--hide-scrollbars", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"]);
const port = await new Promise((ok, fail) => {
  let log = "";
  browser.stderr.on("data", (d) => { log += d; const m = log.match(/ws:\/\/127\.0\.0\.1:(\d+)\//); if (m) ok(m[1]); });
  browser.on("exit", () => fail(new Error("Chrome 이 시작되지 않았습니다.")));
});
const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let seq = 0;
const waiting = new Map();
ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m); waiting.delete(m.id); });
const send = (method, params = {}) => new Promise((ok, fail) => {
  const n = ++seq;
  waiting.set(n, (m) => (m.error ? fail(new Error(`${method}: ${m.error.message}`)) : ok(m.result)));
  ws.send(JSON.stringify({ id: n, method, params }));
});

async function shoot(url, out, w, h) {
  await mkdir(dirname(out), { recursive: true });
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url: base + url });
  await new Promise((r) => setTimeout(r, 2500)); // 물건 읽기와 자동 스크롤이 끝날 때까지
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  await writeFile(out, Buffer.from(data, "base64"));
  console.log(out);
}

const { items, mode } = JSON.parse(await readFile(join(repo, "docs/app/data/listings.json"), "utf8"));
const risky = items.find((i) => i.market && i.fail >= 3 && i.tenants?.length) ?? items.find((i) => i.market && i.flags.some((f) => f.level === "high")) ?? items[0];
const priced = items.find((i) => i.market && !i.flags.some((f) => f.level === "high")) ?? items[0];
const id = encodeURIComponent;
const SHOTS = [
  ["find", `#/find?q=${id("아파트 4억 이하 지분 제외")}`, "", "문장으로 적으면\n조건에 맞게 찾습니다"],
  ["item", `#/item/${id(risky.id)}`, "", "가격보다 위험을\n먼저 확인하세요"],
  ["calc", `#/calc?item=${id(priced.id)}`, "", "넘지 말아야 할\n입찰가를 계산합니다"],
  ["calendar", "#/calendar", "", "마감 날짜를\n달력에서 봅니다"],
  ["map", "#/map?q=", "", "지역별 물건 수를\n지도에서 고릅니다"],
  ["court", "#/calc?tab=court", "", "법원경매 물건은\n직접 입력해 점검합니다"],
];
try {
  const g = join(mobile, "store", "graphics"), home = join(repo, "docs", "home", "img");
  // icon-512.png 은 물건과 무관하고 32비트 PNG 여야 해서 여기서 다시 만들지 않는다 (원본: docs/app/icon.svg)
  await shoot("/mobile/store/src/feature.html", join(g, "feature-1024x500.png"), 1024, 500);
  await shoot("/mobile/store/src/feature.html", join(home, "og.png"), 1024, 500);
  let n = 1;
  for (const [name, hash, to, cap] of SHOTS) {
    const q = `/mobile/store/src/shot.html?hash=${id(hash)}&to=${id(to)}`;
    await shoot(`${q}&cap=${id(cap)}`, join(g, `phone-${n++}-${name}.png`), 1080, 1920);
    if (["find", "item", "calc"].includes(name)) await shoot(q, join(home, `${name}.png`), 750, 1400);
  }
  if (mode !== "live") console.log("주의: 가상의 예시 물건으로 찍었습니다. 스토어에 올리기 전에 실데이터로 다시 찍으세요.");
} finally {
  await send("Browser.close").catch(() => {});
  ws.close();
  server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
}
