/* 앱 설정. 출시 빌드에서는 mobile/scripts/build-web.mjs 가 mobile/app.config.json 값으로 다시 쓴다. */
"use strict";
window.APP_CONFIG = {
  name: "경매에이전트",
  dataUrl: "data/listings.json",
  remoteDataUrl: "https://1976haru.github.io/auction/app/data/listings.json",
  contact: "https://github.com/1976haru/auction/issues",
  ads: false,
};
