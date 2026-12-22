// 안드로이드 전용 기능. 웹 화면(docs/app/app.js)은 window.NativeApp 이 있을 때만 호출한다.
import { AdMob, BannerAdPluginEvents, BannerAdPosition, BannerAdSize } from "@capacitor-community/admob";
import { LocalNotifications } from "@capacitor/local-notifications";

const TAB_HEIGHT = 60;
const DAILY_ID = 1;
let adState = "off"; // off | loading | shown | hidden
let wantAds = false;
let adsReady = null;

const setAdHeight = (px) => document.documentElement.style.setProperty("--ad-h", `${px}px`);

function initAds() {
  adsReady ??= (async () => {
    await AdMob.initialize({ maxAdContentRating: "General" });
    let height = 0;
    await AdMob.addListener(BannerAdPluginEvents.SizeChanged, (s) => {
      if (s.height > 0) height = s.height;
      setAdHeight(adState === "hidden" || !wantAds ? 0 : s.height);
    });
    await AdMob.addListener(BannerAdPluginEvents.FailedToLoad, () => setAdHeight(0));
    return { height: () => height };
  })();
  return adsReady;
}

async function applyAds() {
  try {
    if (wantAds && adState === "off") {
      adState = "loading";
      await initAds();
      const safeBottom = parseFloat(getComputedStyle(document.querySelector(".tabs")).paddingBottom) || 0;
      await AdMob.showBanner({
        adId: window.APP_CONFIG.admobBannerId,
        adSize: BannerAdSize.ADAPTIVE_BANNER,
        position: BannerAdPosition.BOTTOM_CENTER,
        margin: TAB_HEIGHT + Math.round(safeBottom),
        npa: true, // 비맞춤 광고만 요청
      });
      adState = "shown";
      if (!wantAds) await applyAds();
    } else if (wantAds && adState === "hidden") {
      adState = "shown";
      await AdMob.resumeBanner();
      setAdHeight((await adsReady).height());
    } else if (!wantAds && adState === "shown") {
      adState = "hidden";
      await AdMob.hideBanner();
      setAdHeight(0);
    }
  } catch (e) {
    // 광고가 실패해도 앱 기능은 그대로 쓸 수 있어야 한다
    console.warn("ad", e);
    if (adState === "loading") adState = "off";
    setAdHeight(0);
  }
}

// 물건 id(문자열) → 알림 id(양의 32비트 정수)
function noticeId(id) {
  let h = 7;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) | 0;
  return (h >>> 1) + 2 > 0x7fffffff ? 2 : (h >>> 1) + 2;
}

async function allowed() {
  const p = await LocalNotifications.checkPermissions();
  if (p.display === "granted") return true;
  return (await LocalNotifications.requestPermissions()).display === "granted";
}

window.NativeApp = {
  setAds(on) { wantAds = !!on; applyAds(); },

  // 마감 하루 전 같은 시각에 알림. 하루가 안 남았으면 예약하지 않는다
  async remind(it) {
    try {
      const at = new Date(new Date(`${it.end}:00+09:00`).getTime() - 24 * 3600e3);
      if (at <= new Date() || !(await allowed())) return false;
      await LocalNotifications.schedule({
        notifications: [{
          id: noticeId(it.id), title: "내일 입찰이 마감됩니다", body: it.name,
          schedule: { at }, extra: { hash: `#/item/${encodeURIComponent(it.id)}` },
        }],
      });
      return true;
    } catch (e) { console.warn("remind", e); return false; }
  },
  async unremind(id) {
    try { await LocalNotifications.cancel({ notifications: [{ id: noticeId(id) }] }); } catch (e) { console.warn(e); }
  },
  async setDaily(on) {
    try {
      if (!on) { await LocalNotifications.cancel({ notifications: [{ id: DAILY_ID }] }); return true; }
      if (!(await allowed())) return false;
      await LocalNotifications.schedule({
        notifications: [{
          id: DAILY_ID, title: "맡긴 조건을 확인할 시간입니다", body: "앱을 열면 새 물건과 가격 인하를 비교해 드립니다.",
          schedule: { on: { hour: 8, minute: 0 } }, extra: { hash: "#/" },
        }],
      });
      return true;
    } catch (e) { console.warn("daily", e); return false; }
  },
  async clearAll() {
    try {
      const p = await LocalNotifications.getPending();
      if (p.notifications.length) await LocalNotifications.cancel({ notifications: p.notifications.map(({ id }) => ({ id })) });
    } catch (e) { console.warn(e); }
  },
};

LocalNotifications.addListener("localNotificationActionPerformed", (e) => {
  const hash = e.notification?.extra?.hash;
  if (hash) location.hash = hash;
});
