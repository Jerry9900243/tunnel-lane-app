// Android Auto 車機畫面 ＆ 背景語音引擎（同一份程式）
// - mode=car：顯示在車機螢幕（原生端用 VirtualDisplay 把這個 WebView 投到車機），可觸控
// - mode=bg ：接上 Android Auto 時在手機背景執行，不顯示畫面，只做定位比對＋語音/通知
// 原生端提供 window.LaneNative（HTTP、語音、通知）並推送定位 window.__nativeLoc(...)
import 'leaflet/dist/leaflet.css';
import './car.css';
import L from 'leaflet';
import 'leaflet-rotate';
import { TunnelRenderer } from './tunnel-renderer.js';
import { config, getTraffic } from './data/index.js';
import { matchRoad, matchOnRoad, aheadAdvice, Notifier, looksDriving, distKm, RoadLock, GpsFilter, LevelTracker, estimateKm } from './driving.js';
import { sectionLimit } from './data/freeway.js';
import { shoulderAt, shoulderAsLane } from './data/shoulders.js';
import { laneProfileAt } from './data/laneprofile.js';
import { fetchRoute, fetchRoutes, liveEstimate, mainRoadName, Navigator, getPlaces, PLACE_NAMES, saveActive, loadActive, fmtDist, navRoadFor } from './nav.js';
import { openNavSearch, takeNavRequest, getRecent, requestNav } from './navsearch.js';
import { TripRecorder } from './trips.js';
import { playBootAnim, BOOT_MS } from './bootanim.js';
import { ObdPages } from './obdpages.js';
import { cameraAhead, beep } from './cameras.js';
import { SpeedLimits } from './speedlimit.js';
import { ObdSpeed } from './obdspeed.js';
import { Cluster, outsideTemp, watchBattery, currentWeather } from './cluster.js';
import { isHazard } from './data/incidents.js';
import { camsNear, liveSnapshot, liveSrc } from './cctv.js';
import { initWebCarMode, initIdlePause } from './carweb.js';
import { SPEED_ZONES, zoneEnds, zoneApplies } from './data/speedzones.js';
import { level, laneName, esc, tunnelById, roadDirLabel, getSection, mixWithMusic } from './shared.js';

const N = window.LaneNative || null;
const params = new URLSearchParams(location.search);
const MODE = params.get('mode') || 'car';
const FORCE_DEMO = params.has('demo');
// 從手機畫面「車載模式」開啟（嵌在手機頁面上）：語音交給手機頁面唸（它已經在點擊當下解鎖）
const EMBED = params.has('embed') && window.parent !== window;
// iPhone 車載模式：車上螢幕已經有 CarPlay 導航 → 右邊不放地圖，改放「前方 10 公里路況條」
const NOMAP = (!N && MODE === 'car' && !params.has('map') && !params.has('nogps')) || params.has('strip');
const REFRESH_MS = 60_000;
const $ = (s) => document.querySelector(s);

installNativeFetch();
installEmbedFetch();

// 開場動畫狀態（甩表、地圖從地球飛進來）
const intro = { hold: false, sweep: false, flown: false, gps: false };
const state = {
  leftAuto: true, leftMode: null, lastSpec: null,
  traffic: null, lastRefresh: 0, refreshing: false,
  loc: null, match: null, adv: null, hist: null, driving: false,
  manual: null, tab: 'main', dir: 'S', follow: true,
  map: null, gl: null, roadLayer: null, tunnelLayer: null, carMarker: null, canvasRenderer: null,
  renderer: null, rendererKey: '',
  voice: localStorage.getItem('car-voice') !== '0',
  // 地圖視角：3d = 傾斜的車頭朝上（像 Google 導航）、2d = 平面車頭朝上、north = 北方朝上
  view: localStorage.getItem('car-view') || (localStorage.getItem('car-north') === '1' ? 'north' : localStorage.getItem('car-3d-slow') === '1' ? '2d' : '3d'),
  get northUp() { return this.view === 'north'; },
  zoomBias: 0, bearing: 0, pitch: 0, offK: { '3d': 0.28, '2d': 0.22, north: 0.22 },
};
const notifier = new Notifier();
const gpsFilter = new GpsFilter();
const roadLock = new RoadLock();
const limits = new SpeedLimits();
const CITY_DEFAULT_LIMIT = 50; // 市區道路沒有限速資料時的基準
const levels = new LevelTracker();

// ── 原生 HTTP：GET 走同源代理（串流、無 CORS），POST走 JS bridge ──
function installNativeFetch() {
  if (!N) return;
  const orig = window.fetch.bind(window);
  const pending = new Map();
  let seq = 0;
  window.__nativeHttpDone = (id, status, contentType, body) => {
    const p = pending.get(id);
    pending.delete(id);
    if (!p) return;
    if (!status) p.reject(new TypeError(body || '網路連線失敗'));
    else p.resolve(new Response(body, { status, headers: { 'content-type': contentType || 'text/plain' } }));
  };
  window.fetch = (input, init = {}) => {
    const raw = typeof input === 'string' ? input : input.url;
    let u = new URL(raw, location.href);
    if (u.origin === location.origin && u.pathname.startsWith('/freeway/')) {
      u = new URL(`https://tisvcloud.freeway.gov.tw${u.pathname.slice('/freeway'.length)}${u.search}`);
    }
    if (u.origin === location.origin) return orig(input, init);
    const method = (init.method || 'GET').toUpperCase();
    const headers = Object.fromEntries(new Headers(init.headers || {}).entries());
    if (method === 'GET') {
      return orig(`/__proxy?u=${encodeURIComponent(u.href)}&h=${encodeURIComponent(JSON.stringify(headers))}`, { signal: init.signal });
    }
    return new Promise((resolve, reject) => {
      const id = String(++seq);
      pending.set(id, { resolve, reject });
      N.httpPost(id, u.href, JSON.stringify(headers), String(init.body ?? ''));
    });
  };
}

// Android App 的車載模式（嵌在手機 App 裡）：網路請求交給手機 App（原生 HTTP，不受跨網域限制）
function installEmbedFetch() {
  if (N || !EMBED) return;
  let P;
  try { P = window.parent; if (!P.Capacitor?.isNativePlatform?.()) return; } catch { return; }
  const own = window.fetch.bind(window);
  window.fetch = (input, init = {}) => {
    const raw = typeof input === 'string' ? input : input.url;
    let u = new URL(raw, location.href);
    if (u.origin === location.origin && u.pathname.startsWith('/freeway/')) u = new URL(`https://tisvcloud.freeway.gov.tw${u.pathname.slice('/freeway'.length)}${u.search}`);
    if (u.origin === location.origin) return own(input, init);
    const { signal, ...rest } = init; // 跨頁面的 AbortSignal 不能傳過去
    const p = P.fetch(u.href, rest);
    if (!signal) return p;
    return Promise.race([p, new Promise((_, rej) => signal.addEventListener('abort', () => rej(new DOMException('timeout', 'TimeoutError'))))]);
  };
}

function zoomBy(dz) {
  if (!state.map && !state.gl) return;
  if (state.follow) { state.zoomBias = Math.max(-5, Math.min(2.5, state.zoomBias + dz)); followView(); renderMap(); }
  else if (state.gl) state.gl.zoomBy(dz);
  else state.map.setZoom(state.map.getZoom() + dz);
}
// 縮放等級統一用 Leaflet（256px 圖磚）的數字；向量地圖（512px）差 1 級
const mapZoom = () => (state.gl ? state.gl.getZoom() + 1 : state.map?.getZoom() ?? 10);

// 內容沒變就不改 DOM（避免每秒重排版造成卡頓）
const _html = new WeakMap();
function setHtml(el, html) { if (_html.get(el) === html) return false; _html.set(el, html); el.innerHTML = html; return true; }
function setText(el, t) { if (el.textContent !== t) el.textContent = t; }

// ── 給原生端呼叫的介面 ───────────────────────────────
window.__car = {
  // 車機那邊（例如改用 Google 地圖導航）要求停止導航
  stopNav() { if (state.nav) stopNav(); },
  // 車機上未被系統按鈕遮住的區域（CSS px）
  // 平常：車機的系統按鈕會浮在地圖上方，版面不跟著縮（否則點一下畫面整個變小）
  // 分割畫面（車機下方拼圖按鈕）：畫布大小不變，但只有左邊一塊看得到 → 改成只顯示左邊路況、撐滿看得到的那塊
  area(l, t, r, b) { state.area = { l, t, r, b }; state.checkCompact?.(); },
  // 拖曳事件很密：累積起來，每一個畫面只移動一次地圖
  scroll(dx, dy) {
    if (!state.map && !state.gl) return;
    if (state.follow) setFollow(false);
    state.panX = (state.panX || 0) + dx; state.panY = (state.panY || 0) + dy;
    if (state.panRaf) return;
    state.panRaf = requestAnimationFrame(() => {
      state.panRaf = 0;
      const x = state.panX, y = state.panY; state.panX = state.panY = 0;
      if (x || y) { if (state.gl) state.gl.panBy(x, y); else state.map.panBy([x, y], { animate: false }); }
    });
  },
  // 車機點擊（原生端直接呼叫，比網頁 click 可靠）：點在「前方」就算一下
  tapAt(x, y) {
    const el = document.elementFromPoint(x, y);
    if (el?.closest('.road-badge, .hinfo')) tapHead(1);
  },
  // YouTube 蓋在上面時，原生端通知暫停車道動畫（把效能讓給影片）
  hidden(on) { state.hiddenByNative = !!on; syncAnim(); if (!on) drawGauge(); },
  scale(x, y, f) {
    if ((!state.map && !state.gl) || !f) return;
    // 在左側面板上的手勢（包含雙擊）不縮放地圖；快速連點會被車機當成雙擊送來
    const el = x >= 0 && y >= 0 ? document.elementFromPoint(x, y) : null;
    if (el?.closest('#panel')) {
      if (f > 1.5 && el.closest('.road-badge, .hinfo')) tapHead(2);
      else if (f > 1.5 && el.closest('#rearKey')) openRear();
      return;
    }
    if (state.follow) { zoomBy(Math.log2(f)); return; }
    const r = $('#map').getBoundingClientRect();
    if (state.gl) { state.gl.zoomAround(x - r.left, y - r.top, f); return; }
    const pt = L.point(x - r.left, y - r.top);
    state.map.setZoomAround(state.map.containerPointToLatLng(pt), state.map.getZoom() + Math.log2(f), { animate: false });
  },
  cmd(name) {
    if (name === 'zoomIn') zoomBy(1);
    else if (name === 'zoomOut') zoomBy(-1);
    else if (name === 'recenter') { state.manual = null; setFollow(true); renderPanel(); }
    else if (name === 'voice') toggleVoice();
    return state.voice ? 'on' : 'off';
  },
  voiceOn: () => state.voice,
  // 測試用：讀取目前路況資料
  _traffic: () => state.traffic,
  _navCoords: () => state.nav?.rt.coords || null,
};
window.__nativeLoc = (lat, lon, speed, heading, acc) => onLocation({ lat, lon, speed, heading, acc });
// Android 氣壓計：相對高度（公尺），用來判斷是否爬上高架
window.__nativeBaro = (alt) => levels.noteAlt(alt);
// 示範模式測試用：模擬導航快到出口
if (params.has('demo')) {
  window.__demoNavExit = (o) => { state.navExit = o; renderPanel(); };
  // 模擬導航路線接下來經過的路名（測車道級導航）
  window.__demoNavRoads = (names) => { state.nav = names ? { rt: { steps: names.map((n) => ({ name: n })) }, spoken: new Set(), update: () => ({ cur: { name: names[0] }, next: { type: 'continue', icon: '⬆', text: '直行' }, dist: 5000, remain: 0, remainDur: 0 }) } : null; state.navStep = null; state.laneNavSaid = null; renderPanel(); };
}
window.__nativeDiag = (d) => { state.diag = d; if (MODE === 'car' && !state.loc) renderPanel(); };

function diagHtml() {
  const d = state.diag;
  if (!d) return '';
  const perm = { always: '一律允許 ✅', whileInUse: '僅使用時允許 ⚠️', coarse: '大概位置 ⚠️', none: '未授權 ❌' }[d.perm] || d.perm;
  const lines = [
    `定位權限：${perm}`,
    `手機 GPS：${d.gps ? '開啟 ✅' : '關閉 ❌'}`,
    `背景服務：${esc(d.fg)}`,
    `已收到定位：${d.fixes} 次`,
  ];
  if (d.err) lines.push(`錯誤：${esc(d.err)}`);
  let tip = '';
  if (d.perm === 'none') tip = '請在手機上允許「隧道車道」使用位置';
  else if (!d.gps) tip = '請打開手機的「位置」開關';
  else if (d.perm !== 'always') tip = '建議手機 App ⚙ 設定 → Android Auto → 定位改「一律允許」';
  return `<div style="margin-top:10px;font-size:13px;color:#94a3b8;line-height:1.6;text-align:left">${lines.join('<br>')}${tip ? `<br><b style="color:#fbbf24">${tip}</b>` : ''}</div>`;
}

// ── 車輛車速（Android Auto 車機提供，有些車沒有）──
// 有車速時：時速錶用車子的速度（跟儀表一致），定位的速度也換成車速（隧道裡 GPS 斷了也有）
const CAR_SPD_MSG = { 2: '這台車沒有提供車速給 Android Auto', 3: '車速暫時無法取得', 0: '車速狀態未知', '-1': '車機的 Android Auto 版本太舊', '-2': '還沒允許「車輛資訊」權限（手機 App ⚙ 設定 → Android Auto → 按「允許」，再重新開車機畫面）', '-3': '讀取車速失敗', '-4': '車子沒有回應車速' };
// ── OBD（藍牙 ELM327）：原生端背景讀取，每輪送一次 ──
// 檔位用車子的真檔位（取代用車速猜的）；外氣溫度用車子的（取代天氣網站）；其他值先存著給車況模塊用
const obdSpd = new ObdSpeed();
window.__obd = (d) => {
  if (!d) return;
  if (d.status) { state.obdStatus = d.status; return; }
  if (d.blis) { setBlis(d.blis); return; }
  state.obd = { ...(state.obd || {}), ...d, at: performance.now() };
  state.obdSeen = true;
  // OBD 車速比 Android Auto 快很多：左邊儀表直接用它（已經有在顯示時速時才更新）
  if (obdSpd.push(d.speed, d.sn, performance.now()) && gauge.shown != null && carSpeedSeen()) {
    const o = obdSpd.now(performance.now());
    if (o) setGaugeTarget(o.v, false, o.t, true);
  }
  const clu = state.clu;
  if (clu && d.gear) {
    state.obdGearAt = performance.now();
    if (!intro.sweep && d.gear[0] !== '?') clu.setGear(d.gear);   // P／R／N／D1～D8
  }
  if (clu && d.ambient != null) clu.setTemp(d.ambient);
  if (clu && d.soc != null) clu.setBattery(d.soc);                  // 車子的電瓶電量（讀得到時取代手機電量）
  if (clu) clu.setObd(state.obd);
  state.pages?.update(state.obd, gauge.disp);
  syncPages();
};
// OBD 超過 12 秒沒有新資料（接收器斷線、正在重連）：數值變暗，看得出不是即時的
setInterval(() => {
  if (!state.obdSeen) return;
  const stale = performance.now() - (state.obd?.at || 0) > 12_000;
  if (document.body.classList.contains('obd-stale') !== stale) document.body.classList.toggle('obd-stale', stale);
}, 2000);
// 左側模塊：1＝儀表、2＝數據格、3＝增壓錶（要有 OBD 才有 2、3；記住上次看的）
state.leftPage = Math.min(3, Math.max(1, +localStorage.getItem('left-module') || 1));
function syncPages() {
  const clu = state.clu, pages = state.pages;
  if (!clu || !pages || state.pageSliding) return;
  const avail = !!state.obdSeen;
  const page = avail ? state.leftPage : 1;
  const visible = state.cluMode === 'city' && clu.mode === 'on' && state.tab === 'main';
  const key = `${page}|${visible}|${avail}`;
  if (state.pagesKey === key) return;
  state.pagesKey = key;
  // 接了 OBD：左側模塊底部預留看板的空間（模塊內容縮在看板上方）
  if (document.body.classList.contains('obd-res') !== avail) { document.body.classList.toggle('obd-res', avail); requestAnimationFrame(() => { clu.layout(); pages.layout(); }); }
  // 模塊一不放電子看板（空間給儀表；測速照相等提醒照樣語音播報）；國道車道畫面、模塊二／三照常顯示。只有 Android
  document.body.classList.toggle('no-led', visible && page === 1);
  pages.show(page, visible);
  clu.setDots(page, avail && visible);
}
function nextLeftPage() {
  if (!state.obdSeen || state.cluMode !== 'city' || state.pageSliding) return false;
  const from = state.leftPage, to = from % 3 + 1;
  state.leftPage = to;
  localStorage.setItem('left-module', String(to));
  // 滑動動畫進行中先不讓 syncPages 直接切（動畫結束才同步）
  state.pageSliding = true;
  state.pages.slide(from, to, state.clu.el);
  state.clu.setDots(to, true);
  setTimeout(() => { state.pageSliding = false; state.pagesKey = ''; syncPages(); }, 500);
  return true;
}
// ── 車側盲點：車子的雷達說那一側有車 → 螢幕邊緣亮紅光；車子說要閃（那側有車又打方向燈）就閃 ──
// 只顯示車子送來的狀態，不自己判斷。超過 4 秒沒更新＝不知道有沒有車 → 變灰，不能看起來像「沒車」
const blis = {};
function setBlis(v) {
  for (const k of ['l', 'r']) {
    if (v[k] == null) continue;
    const st = v[k] === 0 ? '' : v[k] === 1 ? 'on' : v[k] === 2 ? 'on flash' : 'na';
    drawBlis(k, st);
    clearTimeout(blis[k + 'T']);
    blis[k + 'T'] = setTimeout(() => drawBlis(k, 'na'), 4000);
  }
}
function drawBlis(k, st) {
  if (blis[k] === st) return;       // 狀態沒變就不動，閃爍才不會一直重來
  blis[k] = st;
  let el = document.querySelector(`.blis.${k}`);
  if (!el) {
    el = document.createElement('div');
    el.innerHTML = '<svg viewBox="0 0 24 22" aria-hidden="true"><path d="M12 1.5 L23 20.5 H1z"/></svg>';
    document.body.appendChild(el);
  }
  el.className = `blis ${k} ${st}`;
}
const obdFresh = (k, ms = 10_000) => state.obd && state.obd[k] != null && performance.now() - state.obd.at < ms;

window.__carSpeed = (v, status, note) => {
  const ok = status === 1 && v >= 0;
  if (ok) {
    state.carSpd = { v, t: performance.now() };
    if (String(note || '').startsWith('disp')) obdSpd.learn(v * 3.6, performance.now());   // 只跟「儀表顯示車速」比對
    // 車速來源（儀表顯示車速／原始車速）與更新頻率：每 10 秒記一次給手機 ⚙ 設定看
    const [src, hz] = String(note || '').split('|');
    if (src && performance.now() - (state.carSpdSrcAt || 0) > 10000) {
      state.carSpdSrcAt = performance.now();
      try { localStorage.setItem('car-speed-src', JSON.stringify({ src, hz: Number(hz) || 0, at: new Date().toLocaleString('zh-TW', { hour12: false }) })); } catch { /* ignore */ }
    }
  }
  const prev = state.carSpdStatus;
  state.carSpdStatus = ok ? 1 : status;
  // 測試結果：只在狀態改變時提示＋記錄（手機 App ⚙ 設定看得到）
  if (prev !== state.carSpdStatus) {
    const why = status === -3 || status === -1 ? note || CAR_SPD_MSG[status] : CAR_SPD_MSG[status] || note || '無法取得車速';
    const msg = ok ? '已讀到車輛車速（跟儀表一致，隧道裡也有）' : `${why}，改用 GPS 車速`;
    if (!(prev === 1 && !ok && status === 3)) showAlert({ title: ok ? '🚗 車速來源：車輛' : '🚗 車速來源：GPS', body: msg });
    try { localStorage.setItem('car-speed-test', JSON.stringify({ ok, status, note: msg, at: new Date().toLocaleString('zh-TW', { hour12: false }) })); } catch { /* ignore */ }
  }
  // 沒有定位（地下室）：整個左邊重畫一次（儀表取代「等待 GPS」），有定位時只更新時速
  if (ok && MODE === 'car') { if (!state.loc && $('#viewMain') && !$('#emptyMsg').hidden) renderPanel(); else updateBadge(state.badgeSmall ?? !!state.match); }
};
// 車輛資訊測試結果（原生端每次開車機畫面測一次）：存起來給手機 ⚙ 設定看；跟上次不同時才提示
window.__carInfoTest = (r) => {
  try {
    const prev = JSON.parse(localStorage.getItem('car-info-test') || 'null');
    const items = { ...r };
    localStorage.setItem('car-info-test', JSON.stringify({ at: new Date().toLocaleString('zh-TW', { hour12: false }), items }));
    const okN = Object.values(items).filter((v) => String(v).startsWith('✓')).length;
    // 背景測試：不在車機畫面提示，結果只存起來（手機 ⚙ 設定 → Android Auto 看得到）
    void prev; void okN;
  } catch { /* ignore */ }
};
const carSpeedFresh = () => state.carSpd && performance.now() - state.carSpd.t < 2500;
// 停車時車子不一定持續送車速：1 分鐘內收過就算「車子有連著」（地下室沒 GPS 時儀表照樣顯示，不會一下有一下沒有）
const carSpeedSeen = () => state.carSpd && performance.now() - state.carSpd.t < 60_000;

// ── 加速度（煞車力道用）：用手機的感測器（這台車沒有提供）──
// 取「水平方向」的加速度大小（去掉重力），再平滑；只在減速時當成煞車力道
const motion = { m: 0, at: 0, src: '', g: null };
function noteAccel(h, src) {
  const now = performance.now();
  motion.m += (h - motion.m) * 0.35;
  motion.at = now; motion.src = src;
}
window.addEventListener('devicemotion', (e) => {
  const ig = e.accelerationIncludingGravity;
  if (!ig || ig.x == null) return;
  // 重力方向：含重力的加速度做低通
  const g = motion.g || (motion.g = { x: ig.x, y: ig.y, z: ig.z });
  g.x += (ig.x - g.x) * 0.05; g.y += (ig.y - g.y) * 0.05; g.z += (ig.z - g.z) * 0.05;
  const lin = e.acceleration && e.acceleration.x != null ? e.acceleration : { x: ig.x - g.x, y: ig.y - g.y, z: ig.z - g.z };
  const gn = Math.hypot(g.x, g.y, g.z) || 1, ux = g.x / gn, uy = g.y / gn, uz = g.z / gn;
  const along = lin.x * ux + lin.y * uy + lin.z * uz;
  const hx = lin.x - along * ux, hy = lin.y - along * uy, hz = lin.z - along * uz;
  noteAccel(Math.hypot(hx, hy, hz), 'phone');
});
const motionFresh = () => performance.now() - motion.at < 1000;

// ── 轉彎角速度（隧道推算用）：用手機的陀螺儀，只取繞「垂直軸」的轉動（度／秒）──
const yaw = { r: 0, at: 0, src: '' };
window.addEventListener('deviceorientation', () => {}); // 讓部分瀏覽器開始送感測器資料
window.addEventListener('devicemotion', (e) => {
  const rr = e.rotationRate;
  if (!rr || rr.alpha == null) return;
  const g = motion.g;
  if (!g) return;
  // 手機的角速度（度／秒，alpha=z、beta=x、gamma=y）投影到重力方向＝車子左右轉
  const gn = Math.hypot(g.x, g.y, g.z) || 1;
  yaw.r = (rr.beta * g.x + rr.gamma * g.y + rr.alpha * g.z) / gn;
  yaw.at = performance.now(); yaw.src = 'phone';
});

// ── 初始化 ─────────────────────────────────────────
async function init() {
  if (MODE === 'car') initUi();
  if (N && MODE === 'car') setInterval(drTick, 500);
  if (N || EMBED) {
    // 告訴手機頁面：車機畫面正在播報，手機那邊不要重複唸
    // car-alive：車機畫面正開著（手機這時打開 App 就不再放開機音，避免兩邊聲音疊在一起）
    const beat = () => { localStorage.setItem('engine-alive', String(Date.now())); if (MODE === 'car' && N) localStorage.setItem('car-alive', String(Date.now())); };
    beat(); setInterval(beat, 5_000);
  }
  if (!N) {
    // iPhone／瀏覽器：用手機 GPS
    const startGps = () => {
      if (!navigator.geolocation || params.has('nogps') || state.gpsWatch != null) return;
      // Android App 的車載模式：定位由手機 App 直接送過來（window.__nativeLoc）
      try { if (EMBED && window.parent.__feedsLoc) return; } catch { /* ignore */ }
      state.gpsWatch = navigator.geolocation.watchPosition((p) => onLocation({ lat: p.coords.latitude, lon: p.coords.longitude, speed: p.coords.speed, heading: p.coords.heading, acc: p.coords.accuracy }), () => {}, { enableHighAccuracy: true, maximumAge: 0 });
    };
    if (MODE === 'car' && !params.has('nostart') && !params.has('nogps')) {
      initWebCarMode({ onStart: startGps, speak, getMap: () => state.gl || state.map, embedded: EMBED });
      // 停車 10 分鐘：暫停定位、路況更新、動畫與螢幕常亮；點一下恢復
      state.idle = initIdlePause({
        embedded: EMBED,
        pause: () => {
          if (state.gpsWatch != null) { navigator.geolocation.clearWatch(state.gpsWatch); state.gpsWatch = null; }
          clearInterval(state.refreshT); state.refreshT = null;
          state.idlePaused = true; syncAnim();
        },
        resume: () => {
          state.idlePaused = false; syncAnim();
          startGps(); refresh();
          state.refreshT = setInterval(refresh, REFRESH_MS);
        },
      });
    } else startGps();
  }
  // 開機時路況資料等甩表結束才載入（解析資料很吃效能，甩表那 3 秒不被打斷）
  // 開機時路況資料等開場（甩表＋地圖飛行）結束才載入：解析資料、畫路況線都很吃效能（最多等 16 秒）
  if (BOOT_DEFER) await (BOOT ? Promise.race([new Promise((r) => { intro.onLanded = r; }), new Promise((r) => setTimeout(r, 16_000))]) : new Promise((r) => setTimeout(r, BOOT_DEFER)));
  await refresh();
  if (!state.idlePaused && !state.refreshT) state.refreshT = setInterval(refresh, REFRESH_MS);
}

async function refresh() {
  if (state.refreshing) return;
  state.refreshing = true;
  try {
    state.traffic = await getTraffic({ forceDemo: FORCE_DEMO });
    state.trafficSeq = (state.trafficSeq || 0) + 1;
    evaluate();
    if (MODE === 'car') { renderMap(); renderPanel(); }
  } catch (e) {
    console.warn('更新失敗', e);
  } finally {
    state.refreshing = false; state.lastRefresh = Date.now();
  }
}

// ── 定位 → 比對道路 → 建議 ─────────────────────────
function onLocation(loc) {
  if (!Number.isFinite(loc.lat) || !Number.isFinite(loc.lon)) return;
  if (loc.heading != null && loc.heading < 0) loc.heading = null;
  if (loc.speed != null && loc.speed < 0) loc.speed = null;
  loc.t = Date.now();
  if (carSpeedFresh()) loc.speed = state.carSpd.v; // 車子的速度比 GPS 準
  // 精準度差 / 亂跳 / 停車飄移 → 濾掉
  state.idle?.note(loc);
  if (!gpsFilter.push(loc)) { renderGpsWeak(); return; }
  // 收到可靠的 GPS：結束隧道推算
  if (!Number.isFinite(loc.acc) || loc.acc <= 35) { state.lastGoodFix = loc.t; if (DR.on) stopDr(); }
  else if (DR.on) return; // 推算中：精準度普通的 GPS 先不用（隧道口常會飄）
  renderGpsWeak();
  applyLocation(loc);
}

function applyLocation(loc) {
  // 沒有 GPS 速度時，用前後兩點距離 ÷ 時間估算
  const prev = state.loc;
  if (loc.speed == null && prev && loc.t - prev.t > 500 && loc.t - prev.t < 10_000) {
    loc.speed = (distKm(prev, loc) * 1000) / ((loc.t - prev.t) / 1000);
  }
  loc.tp = performance.now();
  // 畫面上的位置 → 新位置 的差，交給動畫慢慢修正（跳太遠就直接跳過去）
  const shown = state.disp;
  if (shown && distKm(shown, loc) < 0.2) loc.err = [shown.lat - loc.lat, shown.lon - loc.lon];
  state.loc = loc;
  evaluate();
  // 限速：國道優先用高公局官方路段速限；平面道路／省道用開放街圖
  const osm = limits.lookup(loc, !!state.match);
  const off = officialLimit(loc);
  // 市區沒有限速資料（開放街圖還沒標）：先以 50 為基準；國道上、或旁邊是快速道路／省道時不套
  const cityDefault = off == null && osm == null && !state.match && !limits.nearMajor(loc) ? CITY_DEFAULT_LIMIT : null;
  state.limit = off?.limit ?? osm ?? cityDefault;
  state.limitSrc = off ? `官方・${off.name}` : osm != null ? '開放街圖' : cityDefault != null ? '市區預設' : null;
  // 行車紀錄（車機畫面／車載模式才記，背景語音不重複記）
  if (MODE === 'car') {
    state.trip ||= new TripRecorder();
    const v = carSpeedFresh() ? state.carSpd.v * 3.6 : loc.speed != null ? loc.speed * 3.6 : null;
    state.trip.feed(loc, v, state.match);
  }
  if (MODE === 'car') { checkCamera(loc); updateCarMarker(); renderPanel(); navTick(loc); renderCms(loc); }
}

// ── 固定測速照相：前方 600 公尺（慢速 300 公尺）提示音＋語音；看板顯示到經過為止 ──
function checkCamera(loc) {
  const kmh = carSpeedFresh() ? state.carSpd.v * 3.6 : loc.speed != null ? loc.speed * 3.6 : 0;
  const c = kmh > 15 ? cameraAhead(loc, 800) : null;
  state.camAhead = c && c.dist <= (kmh > 70 ? 700 : 400) ? { ...c, kmh } : null;
  if (!state.camAhead) return;
  state.camSaid ||= new Map();
  const at = state.camSaid.get(c.id) || 0;
  if (Date.now() - at < 10 * 60e3 || c.dist > (kmh > 70 ? 600 : 300)) return;
  state.camSaid.set(c.id, Date.now());
  if (!state.voice) return;
  const text = `前方${fmtDist(Math.max(50, Math.round(c.dist / 50) * 50))}測速照相${c.lim ? `，限速${c.lim}` : ''}`;
  if (N?.chimeSay) N.chimeSay(text);
  else { beep(); setTimeout(() => speak(text), 450); }
}

// ── 前方門架資訊看板：前方 3 公里內、同方向的看板有字就淡入；經過後淡出 ──
function renderCms(loc) {
  const el = $('#cmsSign');
  if (!el) return;
  const m = state.match, list = state.traffic?.cms;
  let best = null;
  if (loc && m?.dirKnown && list?.length) {
    const km = estimateKm(m.road.dirs[m.dir], loc) ?? m.point.km;
    for (const c of list) {
      if (c.road !== m.road.name || c.dir !== m.dir || !Number.isFinite(c.km)) continue;
      const d = m.dir === 'S' ? c.km - km : km - c.km; // 前方幾公里
      if (d < -0.05 || d > 3) continue;
      if (!best || d < best.d) best = { c, d };
    }
  }
  // 看板只顯示在左邊電子看板，不語音播報（播報太多）
  state.cmsBest = best;
  // Android Auto 地圖：不放直立看板（內容顯示在左邊電子看板）
  if (!NOMAP) { el.classList.remove('show'); return; }
  if (!best) {
    state.cmsShown = null;
    el.classList.remove('lit');
    // iPhone（路況條）：看板一直在，沒資訊時熄燈；Android 地圖：淡出
    if (NOMAP) { el.classList.add('show'); setHtml($('#cmsText'), ''); setText($('#cmsDist'), m?.dirKnown ? '前方無看板' : '門架看板'); }
    else el.classList.remove('show');
    return;
  }
  const key = `${best.c.id}|${best.c.lines.join('|')}`;
  if (state.cmsShown !== key) {
    state.cmsShown = key;
    // 字的顏色：壅塞／事故 → 紅；順暢 → 綠；其他 → 琥珀色（像真的看板）
    // 直立看板：每一行一直欄、每個字一格（太長的行截到 9 個字）；英數連在一起的當成一格（例如 120、2K）
    const boardH = NOMAP ? $('#cmsText').clientHeight - 16 : innerHeight * 0.5;
    const maxCh = Math.max(4, Math.min(NOMAP ? 14 : 9, Math.floor(boardH / 21)));
    setHtml($('#cmsText'), best.c.lines.slice(0, 4).map((t) => {
      const cells = t.replace(/\s+/g, '').replace(/[-－–—~～]/g, '｜').match(/[A-Za-z0-9.+\-]+|./gu) || [];
      const shown = cells.length > maxCh ? [...cells.slice(0, maxCh - 1), '…'] : cells;
      return `<div class="${/壅塞|事故|封閉|車禍|故障|施工|慢|回堵/.test(t) ? 'red' : /順暢/.test(t) ? 'green' : ''}">${shown.map((ch) => `<span>${esc(ch)}</span>`).join('')}</div>`;
    }).join(''));
  }
  setText($('#cmsDist'), best.d < 0.15 ? '門架看板' : NOMAP ? `前方 ${fmtAhead(best.d)}` : `前方 ${fmtAhead(best.d)} 門架看板`);
  el.classList.add('show', 'lit');
}

function officialLimit(loc) {
  const m = state.match, tr = state.traffic;
  if (!m || !m.dirKnown || !tr?.sections?.length || m.road.kind !== 'freeway') return null;
  const km = estimateKm(m.road.dirs[m.dir], loc) ?? m.point.km;
  return sectionLimit(tr.sections, m.road.name, m.dir, km);
}

function evaluate() {
  const loc = state.loc, tr = state.traffic;
  if (!loc || !tr) return;
  // 導航中：路線目前在哪條國道（含平面／高架）就鎖定那條，不會因為 GPS 飄而判錯或畫面開開關關
  const navRoad = state.nav && !state.navOff ? navRoadFor(state.navStep, tr.roads) : null;
  const m0 = (navRoad && matchOnRoad(tr.roads, loc, state.hist, navRoad)) || matchRoad(tr.roads, loc, state.hist);
  // 高架／平面重疊路段（國 1 與五楊高架等）：判斷在哪一層
  const res = levels.resolve(tr.roads, loc, state.hist, m0, navRoad);
  const raw = res.m;
  state.levelInfo = res.info;
  if (raw && roadLock.road && roadLock.road !== raw.road.name && ((res.info && [res.info.pair.ground, res.info.pair.elevated].includes(roadLock.road)) || raw.road.name === navRoad)) roadLock.force(raw.road.name);
  state.hist = raw ? { road: raw.road.name, km: raw.point.km } : null;
  let m = roadLock.update(raw, loc);
  if (!m && navRoad && raw?.road.name === navRoad) m = raw; // 導航確定在國道上：不用等 3 筆確認
  const now = Date.now();
  if (!m) {
    // 短暫比對不到（GPS 飄、交流道附近）：國道畫面維持 8 秒，不要一下關一下開
    const fast = loc.speed != null && loc.speed * 3.6 > 40;
    if (state.match && fast && now - (state.matchAt || 0) < 8000) return;
    state.match = null; state.adv = null; state.driving = false; return;
  }
  const adv = aheadAdvice(tr, config.tunnels, m, loc);
  state.driving = looksDriving(loc, adv) || !!navRoad;
  if (state.driving) state.matchAt = now;
  state.match = state.driving ? m : null;
  state.adv = state.driving ? adv : null;
  if (state.match && m.dirKnown && state.dir !== m.dir) {
    state.dir = m.dir;
    if (MODE === 'car') { renderMap(); }
  }
  if (!state.match || !m.dirKnown) return;
  // 示範資料不播報（避免假路況）
  if (tr.mode === 'demo' && !FORCE_DEMO) return;
  const msg = notifier.decide(m, adv, level);
  if (!msg) return;
  if (state.voice) speak(msg.speech || msg.title);
  // 畫面不再跳提醒框（擋視線、跟左邊電子看板重複）；語音照唸
  if (MODE === 'car' && msg.kind) popCamFor(msg);
  N?.notify(msg.title, msg.body);
}

function speak(text) {
  if (N) N.speak(text);
  else if (EMBED && window.parent.__speak) window.parent.__speak(text);
  else if ('speechSynthesis' in window) {
    mixWithMusic();
    const u = new SpeechSynthesisUtterance(text); u.lang = 'zh-TW'; speechSynthesis.speak(u);
  }
}

// ══ 以下為車機畫面 ═════════════════════════════════
// iPhone 車載模式：右側改放路況條（時速錶維持在左邊，跟 Android Auto 一樣：平面道路在中間、上國道縮到右上角）
function initStrip() {
  document.body.classList.add('nomap');
  $('#strip').hidden = false;
  requestAnimationFrame(() => renderCms(null)); // 直立看板一開始就在（熄燈）
}

function initLeafletMap() {
  const canvasRenderer = L.canvas({ padding: 0.3, tolerance: 14 });
  const map = L.map('map', {
    zoomControl: false, attributionControl: true, renderer: canvasRenderer, zoomSnap: 0, zoomDelta: 1, inertia: false,
    rotate: true, bearing: 0, rotateControl: false, touchRotate: false, shiftKeyRotate: false,
  });
  // 地圖兩種模式：
  //  大字：512px 圖磚 + zoomOffset -1 → 路名放大一倍（但放大會略糊）
  //  清晰：原生 256px 圖磚 1:1 顯示 → 最銳利（字比較小）
  let tileErrors = 0, useOsm = false, base = null;
  const setTiles = () => {
    if (base) map.removeLayer(base);
    const o = state.sharp ? { updateWhenIdle: false, keepBuffer: 3, tileSize: 256, zoomOffset: 0, maxZoom: 20, maxNativeZoom: 19 } : { updateWhenIdle: false, keepBuffer: 3, tileSize: 512, zoomOffset: -1, maxZoom: 20, maxNativeZoom: 20 };
    // 地圖重設視角時 Leaflet 預設會先把所有圖磚清空再重載 → 畫面閃一下（變成底色）。
    // 改成保留舊圖磚，新的載好才換掉
    const NoFlash = L.TileLayer.extend({ getEvents() { const e = L.TileLayer.prototype.getEvents.call(this); delete e.viewprereset; return e; } });
    const tl = (url, opt) => new NoFlash(url, opt);
    base = useOsm
      ? tl('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { ...o, attribution: '© OpenStreetMap' })
      : tl('https://wmts.nlsc.gov.tw/wmts/EMAP/default/GoogleMapsCompatible/{z}/{y}/{x}', { ...o, attribution: '© 內政部國土測繪中心' });
    base.on('tileerror', () => { if (!useOsm && ++tileErrors === 6) { useOsm = true; setTiles(); } });
    base.addTo(map);
    base.bringToBack();
  };
  state.setTiles = setTiles;
  setTiles();
  const c = state.lastCenter;
  map.setView(c ? [c.lat, c.lon] : [25.0, 121.6], c ? 16 : 10);
  state.map = map; state.canvasRenderer = canvasRenderer; window.__map = map;
  state.roadLayer = L.layerGroup().addTo(map);
  state.tunnelLayer = L.layerGroup().addTo(map);
  map.on('dragstart', () => setFollow(false));
  map.on('zoomend', () => renderMap());

}

function initGlMap(gl) {
  state.gl = gl; window.__gl = gl;
  gl.on('dragstart', () => setFollow(false));
  gl.on('zoomend', () => renderMap());
  if (intro.hold) gl.earth(state.loc?.lat, state.loc?.lon);
  gl.ready.then(() => { gl.loaded = true; state.mapKey = ''; renderMap(); drawRoute(); if (state.loc) { updateCarMarker(); if (state.follow) followView(true); } });
}

// 向量地圖載不出來（圖資被擋、WebGL 掛掉）→ 自動改回點陣地圖
function glFailed(err) {
  if (!state.gl) return;
  console.warn('向量地圖失敗，改用點陣地圖', err);
  state.lastCenter = state.disp || state.loc;
  try { state.gl.remove(); } catch {}
  state.gl = null; window.__gl = null;
  $('#map').innerHTML = '';
  initLeafletMap();
  state.mapKey = '';
  renderMap(); drawRoute();
  if (state.loc) { updateCarMarker(); if (state.follow) followView(true); }
}

function initUi() {
  state.sharp = localStorage.getItem('car-sharp') === '1';
  // 向量地圖（字清楚、轉向時字保持正的）；手機不支援 WebGL 或加 ?raster 時用原本的點陣地圖
  // （背景語音模式不載入地圖程式，省記憶體）
  if (!NOMAP && !params.has('raster')) {
    new Promise((r) => setTimeout(r, BOOT_DEFER)).then(() => import('./carmap.js'))
      .then(({ createGlMap }) => createGlMap('map', { big: !state.sharp, onFail: glFailed }))
      .catch((e) => { console.warn(e); return null; })
      .then((gl) => {
        if (gl) { initGlMap(gl); return; }
        initLeafletMap();
        state.mapKey = ''; renderMap(); if (state.loc) updateCarMarker();
      });
  } else initLeafletMap();
  document.querySelectorAll('.tabs [data-tab]').forEach((b) => b.addEventListener('click', () => {
    // 「隧道」再點一下就關閉，回到主畫面
    setTab(b.dataset.tab === 'tunnel' && state.tab === 'tunnel' ? 'main' : b.dataset.tab);
  }));
  // 車機：第一顆是跑車 → 打開後鏡頭（iPhone／瀏覽器沒有這個功能，維持「前方」）
  if (N?.rearCam) {
    const b = document.querySelector('.tabs [data-tab=main]');
    b.id = 'rearKey'; b.title = '後鏡頭'; b.classList.remove('active'); b.innerHTML = ICON_CAR;
    b.addEventListener('click', openRear);
  }
  $('#voiceBtn').addEventListener('click', toggleVoice);
  $('#autoKey')?.addEventListener('click', toggleLeftAuto);
  $('#modeKey')?.addEventListener('click', switchLeftMode);
  $('#backAuto').addEventListener('click', () => { state.manual = null; setFollow(true); setTab('main'); });
  $('#followBtn').addEventListener('click', () => { setFollow(true); });
  $('#alert').addEventListener('click', () => { $('#alert').hidden = true; });
  $('#camViewClose').addEventListener('click', () => state.closeCamView?.());
  $('#layerBtn').addEventListener('click', () => {
    const info = state.levelInfo;
    if (!info) return;
    levels.setManual(info.pair.key, info.layer === 'ground' ? info.pair.elevated : info.pair.ground);
    evaluate(); renderPanel();
    if (state.voice) speak(info.layer === 'ground' ? '已切換到高架' : '已切換到平面');
  });
  $('#zoomOutBtn').addEventListener('click', () => zoomBy(-1));
  $('#zoomInBtn').addEventListener('click', () => zoomBy(1));
  $('#northBtn').addEventListener('click', () => {
    state.view = { '3d': '2d', '2d': 'north', north: '3d' }[state.view] || '3d';
    state.perfReset = true; // 手動切換：效能統計重新算（不會一切回 3D 就馬上又被自動切走）
    localStorage.setItem('car-view', state.view);
    if (state.view === '3d') localStorage.removeItem('car-3d-slow');
    renderNorth();
    if (state.follow) followView(true);
    else if (state.gl) { if (state.northUp) state.gl.flat(); }
    else { if (state.northUp) state.map.setBearing(0); state.pitch = state.view === '3d' ? 50 : 0; state.map.setPitch(state.pitch); }
  });
  if (NOMAP) initStrip();
  else initNav();
  setInterval(renderGpsWeak, 2000);
  if ($('#viewMain')) {
    state.clu = new Cluster($('#viewMain'), { big: !!N });
    watchBattery((p) => { if (!obdFresh('soc', 60_000)) state.clu.setBattery(p); });
    // 模塊二、三（OBD）：點一下左側儀表區（不是按鈕）就換下一個模塊；車機沒有拖曳手勢，所以用點的
    if (N) {
      state.pages = new ObdPages($('#viewMain'));
      $('#viewMain').addEventListener('click', (e) => {
        if (e.target.closest('button, a, .lane-row, .led-board, .rec')) return;
        // 儀表本身不接收點擊（pointer-events:none），所以用位置判斷：點在左側儀表區範圍內就換頁
        const r = $('#viewMain').getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
        nextLeftPage();
      });
    }
  }
  // Android Auto 分割畫面（車機下方拼圖按鈕）：區塊變窄 → 只顯示左邊路況，不顯示地圖
  const compact = () => {
    if (!N || NOMAP) return;
    const a = state.area || { l: 0, t: 0, r: 0, b: 0 };
    const w = innerWidth - a.l - a.r, h = innerHeight - a.t - a.b;
    const on = w < h * 1.5 || innerWidth < innerHeight * 1.5;
    const rs = document.documentElement.style;
    // 分割畫面：版面貼齊看得到的區域；一般畫面維持原本（不跟著系統按鈕縮）
    const ins = on ? a : { l: 0, t: 0, r: 0, b: 0 };
    const key = `${on}|${ins.l}|${ins.t}|${ins.r}|${ins.b}`;
    if (state.compactKey === key) return;
    state.compactKey = key;
    rs.setProperty('--il', `${ins.l}px`); rs.setProperty('--it', `${ins.t}px`); rs.setProperty('--ir', `${ins.r}px`); rs.setProperty('--ib', `${ins.b}px`);
    document.body.classList.toggle('compact', on);
    requestAnimationFrame(() => { const hd = document.querySelector('.hdr'); if (hd) rs.setProperty('--hh', `${hd.offsetHeight}px`); placeBadge(); state.clu?.layout(); state.renderer?.resize(); });
  };
  state.checkCompact = compact;
  // 標題列高度（導航列跟它一樣高）
  const setHh = () => { const hd = document.querySelector('.hdr'); if (hd?.offsetHeight) document.documentElement.style.setProperty('--hh', `${hd.offsetHeight}px`); };
  setHh(); window.addEventListener('resize', () => requestAnimationFrame(setHh));
  compact();
  window.addEventListener('resize', () => { compact(); placeBadge(); state.clu?.layout(); });
  window.addEventListener('carrotate', () => { placeBadge(); state.clu?.layout(); state.renderer?.resize(); state.gl?.resize(); state.mapKey = ''; renderMap(); if (state.follow) followView(true); });
  renderNorth();
  renderVoice();
  renderPanel();
}

// 後鏡頭：原生端蓋上畫面（連線中地圖照常顯示），右上角 ✕ 關閉。按鈕亮一下，知道有按到
let rearLit = 0;
function openRear() {
  const b = $('#rearKey');
  b.classList.add('lit'); clearTimeout(rearLit);
  rearLit = setTimeout(() => b.classList.remove('lit'), 1200);
  N.rearCam();
}

// 左上標題連點 5 下 → YouTube。車機會把快速連點當成「雙擊縮放」送來（onScale ×2），所以雙擊算 2 下。
// 每一下只要跟「上一下」間隔 2.5 秒內就繼續累加；第 2 下起在路牌上顯示進度
let tapCount = 0, tapLast = 0, tapLblTimer = 0;
function tapHead(n) {
  if (!N?.openYouTube) return; // iPhone／瀏覽器版沒有 YouTube
  const now = Date.now();
  if (now - tapLast > 2500) tapCount = 0;
  tapLast = now;
  tapCount += n;
  clearTimeout(tapLblTimer);
  if (tapCount >= 5) { tapCount = 0; tapLast = 0; renderHeader(); N.openYouTube(); return; }
  if (tapCount >= 2) $('#rb').textContent = `${tapCount}/5`;
  tapLblTimer = setTimeout(() => { tapCount = 0; renderPanel(); }, 2600);
}

function setFollow(on) {
  state.follow = on;
  $('#followBtn').hidden = on || !state.loc;
  if (on) { state.zoomBias = 0; followView(); }
}

// 定位訊號弱（例如地下室）：地圖停在最後的位置，右上角顯示提示
function renderGpsWeak() {
  const el = $('#gpsWeak');
  if (!el) return;
  el.hidden = !gpsFilter.weak && !DR.on;
  setText(el, DR.on ? '🚇 隧道內・依車速推算位置' : '📡 GPS 訊號弱・地圖暫停更新');
  el.classList.toggle('dr', DR.on);
}

// ── 隧道內推算位置（需要車輛車速）──
// GPS 斷了超過 2.5 秒、但車子還在跑：從最後的里程開始，用「車速 × 時間」沿著道路往前推，
// 每 0.5 秒送出一個推算位置（里程、前方路況、地圖、導航都繼續更新）；收到可靠的 GPS 就停止
const DR = { on: false };
function drTick() {
  const now = Date.now();
  const tr = state.traffic;
  if (!tr) return;
  if (DR.on) {
    if (!carSpeedFresh() || now - DR.start > 20 * 60e3 || Math.abs(DR.km - DR.km0) > 25) { stopDr(); return; }
  } else {
    const m = state.match;
    if (!carSpeedFresh() || state.carSpd.v < 2 || !m || !m.dirKnown || !state.loc || now - (state.lastGoodFix || now) < 2500) return;
    const km0 = estimateKm(m.road.dirs[m.dir], state.loc) ?? m.point.km;
    if (!Number.isFinite(km0)) return;
    Object.assign(DR, { on: true, road: m.road.name, dir: m.dir, km: km0, km0, start: now, t: now });
    renderGpsWeak();
  }
  const dt = Math.min(2, (now - DR.t) / 1000);
  DR.t = now;
  DR.km += (DR.dir === 'S' ? 1 : -1) * (state.carSpd.v * dt) / 1000;
  const a = kmToLatLng(tr, DR.road, DR.dir, DR.km);
  if (!a) { stopDr(); return; }
  const b = kmToLatLng(tr, DR.road, DR.dir, DR.km + (DR.dir === 'S' ? 0.08 : -0.08));
  const R = Math.PI / 180;
  const heading = b && (b[0] !== a[0] || b[1] !== a[1])
    ? (Math.atan2(Math.sin((b[1] - a[1]) * R) * Math.cos(b[0] * R), Math.cos(a[0] * R) * Math.sin(b[0] * R) - Math.sin(a[0] * R) * Math.cos(b[0] * R) * Math.cos((b[1] - a[1]) * R)) / R + 360) % 360
    : state.loc?.heading ?? null;
  // 陀螺儀：累計車子實際轉了幾度，跟道路本身彎的角度比；差 50° 以上持續 3 秒＝已經離開主線（下匝道）→ 停止推算
  if (performance.now() - yaw.at < 1000 && heading != null) {
    if (DR.h0 == null) { DR.h0 = heading; DR.turn = 0; DR.off = 0; }
    DR.turn += yaw.r * dt;
    const roadTurn = ((heading - DR.h0 + 540) % 360) - 180;
    // 手機轉向的正負不一定跟道路角度相同：兩種方向都比，取比較接近的
    const diff = Math.min(Math.abs(DR.turn - roadTurn), Math.abs(-DR.turn - roadTurn));
    DR.off = diff > 50 && state.carSpd.v > 5 ? DR.off + dt : 0;
    if (DR.off >= 3) { stopDr(); return; }
  }
  applyLocation({ lat: a[0], lon: a[1], speed: state.carSpd.v, heading, acc: 10, t: now, dr: true });
}
function stopDr() { DR.on = false; DR.h0 = null; renderGpsWeak(); }

function renderNorth() {
  const b = $('#northBtn');
  if (b) b.textContent = { '3d': '3D', '2d': '2D', north: '北方' }[state.view];
}

// 導航視角：依車速自動縮放、車頭朝上、車子放在地圖下方看得到前方
// GPS 一秒才一筆；畫面每秒 30 張，用「最後一筆位置 + 車速 × 經過時間」推估目前位置，
// 新的一筆進來時把誤差在 0.7 秒內慢慢修掉 → 地圖像 Google 導航一樣連續滑動，不會一秒跳一次
const M_PER_DEG = 111320;
function displayPos(now) {
  const loc = state.loc;
  if (!loc) return null;
  const dt = Math.min(1.5, Math.max(0, (now - loc.tp) / 1000));
  let lat = loc.lat, lon = loc.lon;
  const hd = loc.heading ?? (loc.speed > 2 ? state.bearing : null);
  if (loc.speed > 1.5 && hd != null) {
    const d = loc.speed * dt, r = (hd * Math.PI) / 180;
    lat += (d * Math.cos(r)) / M_PER_DEG;
    lon += (d * Math.sin(r)) / (M_PER_DEG * Math.cos((lat * Math.PI) / 180));
  }
  const k = Math.max(0, 1 - (now - loc.tp) / 700);
  if (loc.err && k > 0) { lat += loc.err[0] * k; lon += loc.err[1] * k; }
  return { lat, lon };
}

// 依車速分 4 段縮放；換段要超過門檻 ±6 km/h 才換（車速在門檻附近時不會一直縮放 → 不閃）
const ZOOM_BANDS = [[0, 17.6], [30, 17], [70, 16.5], [100, 16.2]];
function targetZoom() {
  const loc = state.loc;
  const kmh = loc?.speed != null ? loc.speed * 3.6 : 0;
  let b = state.zoomBand ?? 0;
  while (b < ZOOM_BANDS.length - 1 && kmh > ZOOM_BANDS[b + 1][0] + 6) b++;
  while (b > 0 && kmh < ZOOM_BANDS[b][0] - 6) b--;
  state.zoomBand = b;
  return Math.max(12, Math.min(19.5, ZOOM_BANDS[b][1] + state.zoomBias));
}

// 每個畫面呼叫一次；force = 立刻對準（按「目前位置」、改縮放時）
function followView(force = true, frameDt = 0) {
  if (intro.hold && state.gl) return; // 開場地圖還停在地球／正在飛：不要跟隨
  const loc = state.loc, map = state.map;
  if (!loc || (!map && !state.gl)) return;
  const now = performance.now();
  const pos = state.disp || displayPos(now);
  if (!pos) return;
  const kmh = loc.speed != null ? loc.speed * 3.6 : 0;
  // 方向：車速夠快才轉，平滑旋轉
  if (loc.heading != null && kmh > 8) {
    const diff = ((loc.heading - state.bearing + 540) % 360) - 180;
    const a = force && !frameDt ? 1 : 1 - Math.exp(-frameDt / 0.45);
    state.bearing = (state.bearing + diff * a + 360) % 360;
  }
  const up = state.northUp ? 0 : state.bearing;
  if (state.gl) { followGl(pos, up, force, frameDt); return; }
  const want = (360 - up) % 360;
  if (Math.abs(((map.getBearing() - want + 540) % 360) - 180) > 0.15) map.setBearing(want);
  // 3D：地圖往後傾斜 50 度；切換時約 0.5 秒平滑傾斜
  const wantPitch = state.view === '3d' ? 50 : 0;
  if (Math.abs(state.pitch - wantPitch) > 0.2) {
    const a = force && !frameDt ? 1 : 1 - Math.exp(-(frameDt || 0.033) / 0.18);
    state.pitch += (wantPitch - state.pitch) * a;
    if (Math.abs(state.pitch - wantPitch) <= 0.2) state.pitch = wantPitch;
    map.setPitch(state.pitch);
  } else if (map.getPitch() !== wantPitch) { state.pitch = wantPitch; map.setPitch(wantPitch); }
  const z = targetZoom();
  // 車子放在地圖高度約 72%（3D 約 78%）處，前方多看一點。
  // 傾斜時透視會讓位置偏掉，所以每個畫面量一下車子實際在畫面上的位置，慢慢修正前移量
  const h = map.getSize().y;
  const wantY = h * (state.pitch > 1 ? 0.78 : 0.72);
  const ks = state.offK, mode = state.pitch > 1 ? '3d' : state.view;
  if (!force && frameDt) {
    const cy = map.latLngToContainerPoint([pos.lat, pos.lon]).y;
    const err = (cy - wantY) / h;
    if (Math.abs(err) > 0.003) ks[mode] = Math.max(0.05, Math.min(0.9, ks[mode] - err * 0.25));
  }
  const mpp = (156543.03392 * Math.cos((pos.lat * Math.PI) / 180)) / 2 ** z;
  const d = h * ks[mode] * mpp;
  const r = (up * Math.PI) / 180;
  const center = L.latLng(pos.lat + (d * Math.cos(r)) / M_PER_DEG, pos.lon + (d * Math.sin(r)) / (M_PER_DEG * Math.cos((pos.lat * Math.PI) / 180)));
  if (Math.abs(map.getZoom() - z) > 0.01 || force) { map.setView(center, z, { animate: false }); return; }
  // 小幅移動：直接平移圖層（不重設整張地圖），每 0.5 秒才通知圖層更新一次
  const off = map.latLngToContainerPoint(center).subtract(map.getSize().divideBy(2));
  if (Math.abs(off.x) > map.getSize().x / 2 || Math.abs(off.y) > h / 2) { map.setView(center, z, { animate: false }); return; }
  if (Math.abs(off.x) < 0.05 && Math.abs(off.y) < 0.05) return;
  map._rawPanBy(off);
  map.fire('move');
  if (now - (state.lastMoveEnd || 0) > 500) { state.lastMoveEnd = now; map.fire('moveend'); }
}

// 向量地圖：一次設定中心、縮放、方向、傾斜；車子固定在畫面 72%（3D 78%）高度
function followGl(pos, up, force, frameDt) {
  state.gl.land(); // 開始跟隨時一定已經離開「太空」狀態（不然車子箭頭、路名會一直藏著）
  const wantPitch = state.view === '3d' ? 50 : 0;
  if (Math.abs(state.pitch - wantPitch) > 0.2) {
    const a = force && !frameDt ? 1 : 1 - Math.exp(-(frameDt || 0.033) / 0.18);
    state.pitch += (wantPitch - state.pitch) * a;
    if (Math.abs(state.pitch - wantPitch) <= 0.2) state.pitch = wantPitch;
  } else state.pitch = wantPitch;
  state.gl.camera({ lat: pos.lat, lon: pos.lon, zoom: targetZoom() - 1, bearing: up, pitch: state.pitch, f: state.pitch > 1 ? 0.78 : 0.72 });
}

// 30fps 動畫：車子位置、箭頭、地圖跟隨
function startNavLoop() {
  if (state.navLoop) return;
  state.navLoop = true;
  let last = 0, slot = -1, fps = 30, prevT = 0, slow3d = 0;
  const gaps = [];
  const loop = (t) => {
    requestAnimationFrame(loop);
    // 開場飛行中：鏡頭由開場控制，也不計入效能統計（不然會誤判 3D 太慢而自動切 2D）
    if (!state.loc || !(state.gl?.hasCar() || (state.map && state.carMarker)) || state.hiddenByNative || document.hidden || intro.hold) { last = 0; prevT = 0; return; }
    if (state.perfReset) { state.perfReset = false; gaps.length = 0; slow3d = 0; prevT = 0; }
    // 自動降載：手機太慢（平均每張超過 45ms）就改每秒 15 張，順暢度優先於張數
    if (prevT) { gaps.push(t - prevT); if (gaps.length > 90) gaps.shift(); }
    prevT = t;
    if (gaps.length === 90) {
      const avg = gaps.reduce((a, b) => a + b, 0) / 90;
      fps = avg > 45 ? 15 : avg < 25 ? 30 : fps;
      // 3D 太吃效能（平均每張 > 55ms，持續兩輪）→ 自動切回 2D 並記住；按按鈕仍可手動改回 3D
      if (state.view === '3d' && state.pitch > 40 && avg > 55) {
        if (++slow3d >= 2) {
          slow3d = 0; gaps.length = 0;
          state.view = '2d'; localStorage.setItem('car-view', '2d'); localStorage.setItem('car-3d-slow', '1');
          renderNorth();
          showAlert({ title: '已自動切換為 2D 地圖', body: '這支手機跑 3D 地圖比較吃力，為了順暢先改用 2D。想再試 3D，按地圖下方「2D」按鈕切換。' });
        }
      } else slow3d = 0;
    }
    const idx = Math.floor((t * fps) / 1000);
    if (idx === slot) return;
    slot = idx;
    const dt = last ? Math.min(0.2, (t - last) / 1000) : 0;
    last = t;
    const pos = displayPos(t);
    state.disp = pos;
    if (state.gl) state.gl.setCar(pos.lat, pos.lon, state.loc?.heading ?? state.bearing, CAR_HTML);
    else state.carMarker.setLatLng([pos.lat, pos.lon]);
    if (state.follow) followView(false, dt);
    setArrow();
  };
  requestAnimationFrame(loop);
}

function setArrow() {
  if (state.gl) return; // 向量地圖：箭頭用真實方位角貼在地面（setCar 處理）
  const svg = state.carMarker?.getElement()?.querySelector('svg');
  if (!svg) return;
  // 箭頭方向 = 行進方向 + 地圖旋轉角
  const rot = Math.round((((state.loc?.heading ?? state.bearing) + (state.map.getBearing?.() || 0) + 360) % 360) * 2) / 2;
  if (svg.__rot !== rot) { svg.__rot = rot; svg.style.transform = `rotate(${rot}deg)`; }
}

// 左模塊右下兩顆鍵：① 自動偵測切換 開／停 ② 切換 儀表 ⇄ 國道車道（按②會自動停止偵測，固定在選的畫面）
function renderLeftKeys() {
  const a = $('#autoKey'), m = $('#modeKey');
  if (!a || !m) return;
  a.classList.toggle('off', !state.leftAuto);
  a.innerHTML = state.leftAuto ? ICON_AUTO : ICON_LOCK;
  m.innerHTML = state.leftMode === 'lanes' ? ICON_GAUGE : ICON_LANES; // 顯示「按下去會切到」的畫面
}
const ICON_AUTO = '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 0 1-14 5.3"/><path d="M4 12a8 8 0 0 1 14-5.3"/><path d="M18 3v4h-4"/><path d="M6 21v-4h4"/></svg>';
const ICON_LOCK = '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
// 使用者自己的車頭（Focus ST-Line，照照片描的）
const ICON_CAR = '<svg viewBox="56 470 664 456" width="44" height="30" aria-hidden="true"><path d="M388 482C320 482 255 485 210 491C190 520 165 570 148 610C120 628 95 650 84 672C70 700 66 740 66 780V880C66 900 78 910 100 911C200 916 300 916 388 916C476 916 576 916 676 911C698 910 710 900 710 880V780C710 740 706 700 692 672C681 650 656 628 628 610C611 570 586 520 566 491C521 485 456 482 388 482Z" fill="currentColor"/><g><path d="M70 594C70 580 84 574 104 574C122 574 128 584 126 600L122 618C100 618 70 612 70 594Z" fill="currentColor"/></g><g transform="matrix(-1 0 0 1 776 0)"><path d="M70 594C70 580 84 574 104 574C122 574 128 584 126 600L122 618C100 618 70 612 70 594Z" fill="currentColor"/></g><g fill="var(--panel2)"><path d="M388 508C325 508 270 510 226 516C208 545 192 578 180 606C250 600 320 598 388 598C456 598 526 600 596 606C584 578 568 545 550 516C506 510 451 508 388 508Z"/><path d="M388 738C320 738 260 742 208 754C222 782 240 806 264 822C300 830 340 832 388 832C436 832 476 830 512 822C536 806 554 782 568 754C516 742 456 738 388 738Z"/><g><path d="M92 668C130 676 176 694 208 716C196 734 170 738 140 734C112 730 94 722 90 710Z"/><path d="M96 792L180 812C200 826 210 838 206 850L170 872H100Z"/></g><g transform="matrix(-1 0 0 1 776 0)"><path d="M92 668C130 676 176 694 208 716C196 734 170 738 140 734C112 730 94 722 90 710Z"/><path d="M96 792L180 812C200 826 210 838 206 850L170 872H100Z"/></g><path d="M250 852H526L512 882H264Z"/></g><g><path d="M104 684C134 690 160 700 182 713" stroke="currentColor" stroke-width="13" fill="none" stroke-linecap="round"/></g><g transform="matrix(-1 0 0 1 776 0)"><path d="M104 684C134 690 160 700 182 713" stroke="currentColor" stroke-width="13" fill="none" stroke-linecap="round"/></g></svg>';
const ICON_GAUGE = '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.9 18.5a9 9 0 1 1 14.2 0"/><path d="M12 14l4-5"/><circle cx="12" cy="14" r="1.4" fill="currentColor"/></svg>';
const ICON_LANES = '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M8 3L4 21"/><path d="M16 3l4 18"/><path d="M12 4v3M12 11v3M12 18v3"/></svg>';
function toggleLeftAuto() {
  state.leftAuto = !state.leftAuto;
  if (state.leftAuto && state.tab !== 'main') setTab('main');
  renderPanel();
}
function switchLeftMode() {
  state.leftAuto = false;
  state.leftMode = state.leftMode === 'lanes' ? 'city' : 'lanes';
  if (state.tab !== 'main') setTab('main');
  renderPanel();
}

function setTab(tab) {
  state.tab = tab;
  document.querySelectorAll('.tabs [data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab && b.id !== 'rearKey'));
  renderPanel();
}

function toggleVoice() {
  state.voice = !state.voice;
  localStorage.setItem('car-voice', state.voice ? '1' : '0');
  renderVoice();
  if (state.voice) speak('語音播報開啟');
}
function renderVoice() {
  const b = $('#voiceBtn');
  if (!b) return;
  b.textContent = state.voice ? '🔊' : '🔇';
  b.classList.toggle('off', !state.voice);
}

let alertTimer = 0;
function showAlert({ title, body }) {
  const el = $('#alert');
  el.innerHTML = `${esc(title)}<small>${esc(body)}</small>`;
  el.hidden = false;
  clearTimeout(alertTimer);
  alertTimer = setTimeout(() => { el.hidden = true; }, 12_000);
}

// ── 地圖 ───────────────────────────────────────────
function renderMap() {
  const tr = state.traffic;
  if (!tr || (!state.map && !state.gl) || NOMAP) return;
  const z = mapZoom();
  const w = z >= 15 ? 7 : z >= 13 ? 9 : z >= 11 ? 6 : 4;
  const op = z >= 15 ? 0.6 : 0.95;
  // 只有資料、方向或線寬級距改變時才重畫（縮放、跟車時不必每次重建）
  const key = `${state.trafficSeq}|${state.dir}|${w}|${op}|${z >= 11}|${z >= 12}|${state.gl ? 'gl' : 'lf'}`;
  if (key === state.mapKey) return;
  state.mapKey = key;
  const o = buildOverlays(tr, z, w, op);
  if (state.gl) state.gl.setOverlays(o);
  else drawLeaflet(o);
}

// 地圖上要畫的東西（兩種地圖共用）：路況線、偵測點、監視器、事件圖示、隧道名稱
function buildOverlays(tr, z, w, op) {
  const o = { lines: [], dots: [], labels: [], pins: [] };
  const nearestVd = (run, ll) => {
    let best = run[0], bd = Infinity;
    for (const p of run) { const d = (p.lat - ll.lat) ** 2 + (p.lon - ll.lng) ** 2; if (d < bd) { bd = d; best = p; } }
    return best.vdId;
  };
  for (const r of Object.values(tr.roads || {})) {
    const pts = r.dirs[state.dir];
    const hw = r.kind === 'highway';
    // 相鄰、同顏色的路段合併成一條線（圖層數大減，地圖移動更順）
    let run = null, runColor = null;
    const flush = () => {
      if (run && run.length > 1) {
        const pr = run;
        o.lines.push({ coords: pr.map((p) => [p.lat, p.lon]), color: runColor, weight: hw ? w * 0.8 : w, opacity: op,
          onClick: (ll) => pick({ kind: 'road', road: r.name, dir: state.dir, vdId: nearestVd(pr, ll) }) });
      }
      run = null;
    };
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      if (!Number.isFinite(a.lat) || !Number.isFinite(b.lat) || !Number.isFinite(a.km) || !Number.isFinite(b.km) || Math.abs(a.km - b.km) > (hw ? 6 : 4)) { flush(); continue; }
      const color = level(a.avg)?.color || '#64748b';
      if (run && color === runColor && run[run.length - 1] === a) run.push(b);
      else { flush(); run = [a, b]; runColor = color; }
    }
    flush();
    if (z < 11) continue;
    for (const p of pts) {
      if (!Number.isFinite(p.lat) || r.kind !== 'highway') continue;
      o.dots.push({ lat: p.lat, lon: p.lon, radius: 7, color: level(p.avg)?.color || '#64748b', onClick: () => pick({ kind: 'road', road: r.name, dir: state.dir, vdId: p.vdId }) });
    }
  }
  // 事故／施工／散落物位置（依里程換算到道路線上）
  for (const e of tr.incidents || []) {
    if (!isHazard(e) || e.group !== state.dir) continue;
    const ll = kmToLatLng(tr, e.road, e.group, e.fromKm);
    if (!ll) continue;
    const icon = /施工/.test(e.name + e.type) ? '🚧' : /事故|故障/.test(e.name + e.type) ? '🚨' : '⚠';
    o.pins.push({ lat: ll[0], lon: ll[1], html: `<span class="inc-pin">${icon}</span>` });
  }
  // 監視器位置（藍點，點一下看畫面）
  if (z >= 12) {
    for (const cam of tr.cctvs || []) {
      if (cam.simulated || !Number.isFinite(cam.lat) || !(cam.streamUrl || cam.imageUrl)) continue;
      o.dots.push({ lat: cam.lat, lon: cam.lon, radius: 6, color: '#38bdf8', onClick: () => openCamView(cam) });
    }
  }
  if (z < 11) return o;
  for (const t of config.tunnels) {
    const d = tr.tunnels?.[t.id]?.[state.dir];
    const color = level(d?.avg)?.color || '#64748b';
    o.lines.push({ coords: t.coords, color, weight: 9, dash: true, onClick: () => pick({ kind: 'tunnel', id: t.id, dir: state.dir }) });
    if (z >= 12) {
      const mid = t.coords[Math.floor((t.coords.length - 1) / 2)];
      o.labels.push({ lat: mid[0], lon: mid[1], text: `${t.name} ${d?.avg ?? '–'}`, html: `<span class="t-lbl">${esc(t.name)} ${d?.avg ?? '–'}</span>` });
    }
  }
  return o;
}

function drawLeaflet(o) {
  const R = state.canvasRenderer;
  const g = state.roadLayer, tg = state.tunnelLayer;
  g.clearLayers(); tg.clearLayers();
  for (const l of o.lines) {
    if (l.dash) {
      L.polyline(l.coords, { renderer: R, color: '#000', weight: 14, opacity: 0.5 }).addTo(tg);
      L.polyline(l.coords, { renderer: R, color: l.color, weight: l.weight, dashArray: '2 12' }).addTo(tg).on('click', (e) => l.onClick?.(e.latlng));
    } else {
      L.polyline(l.coords, { renderer: R, color: l.color, weight: l.weight, opacity: l.opacity, lineCap: 'round', lineJoin: 'round' }).addTo(g).on('click', (e) => l.onClick?.(e.latlng));
    }
  }
  for (const d of o.dots) {
    L.circleMarker([d.lat, d.lon], { renderer: R, radius: d.radius, color: '#0b1220', weight: 2, fillColor: d.color, fillOpacity: 1 }).addTo(g).on('click', () => d.onClick?.());
  }
  for (const p of o.pins) L.marker([p.lat, p.lon], { interactive: false, zIndexOffset: 500, icon: L.divIcon({ className: '', html: p.html, iconSize: [0, 0] }) }).addTo(tg);
  for (const t of o.labels) L.marker([t.lat, t.lon], { interactive: false, icon: L.divIcon({ className: '', html: t.html, iconSize: [0, 0] }) }).addTo(tg);
}

// 道路里程 → 地圖座標（在偵測點之間線性內插）
function kmToLatLng(tr, road, dir, km) {
  const pts = tr.roads?.[road]?.dirs?.[dir];
  if (!pts?.length || !Number.isFinite(km)) return null;
  let best = null;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (![a.km, b.km, a.lat, b.lat].every(Number.isFinite)) continue;
    const lo = Math.min(a.km, b.km), hi = Math.max(a.km, b.km);
    if (km >= lo && km <= hi && hi - lo < 8) {
      const f = hi > lo ? (km - a.km) / (b.km - a.km) : 0;
      return [a.lat + (b.lat - a.lat) * f, a.lon + (b.lon - a.lon) * f];
    }
    const d = Math.min(Math.abs(km - a.km), Math.abs(km - b.km));
    if (d < 1 && (!best || d < best.d)) best = { d, ll: Math.abs(km - a.km) < Math.abs(km - b.km) ? [a.lat, a.lon] : [b.lat, b.lon] };
  }
  return best?.ll || null;
}

function pick(spec) {
  state.manual = spec;
  setFollow(false);
  setTab('main');
}

const CAR_HTML = '<div class="car-pos"><svg viewBox="0 0 34 34"><circle cx="17" cy="17" r="15" fill="#1d4ed8" stroke="#fff" stroke-width="3"/><path d="M17 6 L25 25 L17 21 L9 25 Z" fill="#fff"/></svg></div>';
function updateCarMarker() {
  const loc = state.loc, map = state.map;
  if (!loc || NOMAP) return;
  if (state.gl) {
    if (!state.gl.hasCar()) {
      state.gl.setCar(loc.lat, loc.lon, loc.heading ?? state.bearing, CAR_HTML);
      state.follow = true;
      state.disp = { lat: loc.lat, lon: loc.lon };
      followView(true);
      startNavLoop();
    }
    $('#followBtn').hidden = state.follow;
    return;
  }
  if (!map) return;
  if (!state.carMarker) {
    const html = CAR_HTML;
    state.carMarker = L.marker([loc.lat, loc.lon], { interactive: false, zIndexOffset: 1000, icon: L.divIcon({ className: '', html, iconSize: [34, 34], iconAnchor: [17, 17] }) }).addTo(map);
    state.follow = true;
    state.disp = { lat: loc.lat, lon: loc.lon };
    followView(true);
    setArrow();
    startNavLoop();
  }
  $('#followBtn').hidden = state.follow;
}

// ── 導航（家 ↔ 公司）────────────────────────────────
function initNav() {
  document.querySelectorAll('#navStart [data-go]').forEach((b) => b.addEventListener('click', () => startNav(b.dataset.go)));
  $('#navStop').addEventListener('click', () => { stopNav(); navSpeak('已結束導航'); });
  // 導航語音開關（只關導航的語音：轉彎、出口、走哪條車道…；路況提醒照常）
  state.navVoice = localStorage.getItem('nav-voice') !== '0';
  renderNavVoice();
  $('#navVoiceBtn')?.addEventListener('click', () => { state.navVoice = !state.navVoice; localStorage.setItem('nav-voice', state.navVoice ? '1' : '0'); renderNavVoice(); if (state.navVoice) speak('導航語音開啟'); });
  // 手機 App 設定地點後（同一個 App 共用儲存空間）馬上出現按鈕
  window.addEventListener('storage', (e) => { if (e.key === 'nav-places' || e.key === 'nav-recent') renderNavStart(); if (e.key === 'nav-request') checkNavRequest(); });
  setInterval(renderNavStart, 15_000);
  // 手機上搜尋地址按「導航」→ 這裡接手（每 2 秒看一次）
  setInterval(checkNavRequest, 2000);
  $('#navStart').addEventListener('click', (e) => {
    const b = e.target.closest('[data-recent],[data-search]');
    if (!b) return;
    if (b.dataset.search != null) openNavSearch({ near: state.loc, onPick: (p) => { requestNav(p); checkNavRequest(); } });
    else { const p = getRecent()[+b.dataset.recent]; if (p) startNav(p); }
  });
  // 車機重新連線（熄火再發動）：3 小時內的導航自動接著走
  state.navResume = loadActive();
  renderNavStart();
}

function checkNavRequest() {
  if (state.navBusy || !state.loc) return;   // 還沒定位：先不拿，等定位好再開始
  const d = takeNavRequest();
  if (!d) return;
  if (state.nav) stopNav();
  startNav(d);
}

function renderNavStart() {
  const el = $('#navStart');
  if (!el) return;
  const pl = getPlaces();
  let any = false;
  el.querySelectorAll('[data-go]').forEach((b) => { const ok = !!pl[b.dataset.go]; b.hidden = !ok; any ||= ok; });
  // 最近搜尋的 2 個地點；不是 Android Auto（手機車載模式）時多一顆「🔍 搜尋」可以直接打字
  const rec = getRecent().slice(0, 2);
  const html = rec.map((p, i) => `<button class="mbtn nav-recent" data-recent="${i}">📍 ${esc(p.name.length > 8 ? `${p.name.slice(0, 8)}…` : p.name)}</button>`).join('') + (!N ? '<button class="mbtn" data-search>🔍 搜尋</button>' : '');
  let box = el.querySelector('.nav-more');
  if (!box) { box = document.createElement('span'); box.className = 'nav-more'; el.appendChild(box); }
  if (box.innerHTML !== html) box.innerHTML = html;
  any ||= rec.length > 0 || !N;
  el.hidden = !any || !!state.nav || state.navBusy;
}

// key：'home'／'work'（設定的地點），或直接給地點 { lat, lon, name }（搜尋來的）
async function startNav(key, { resume = false } = {}) {
  const custom = typeof key === 'object' && key;
  const dest = custom ? { lat: key.lat, lon: key.lon, name: key.name } : getPlaces()[key];
  if (!dest) return;
  const name = custom ? key.name || '目的地' : PLACE_NAMES[key];
  if (custom) key = 'custom';
  if (!state.loc) { showAlert({ title: '還沒定位到目前位置', body: '等 GPS 定位好再按一次' }); return; }
  if (state.navBusy) return;
  state.navBusy = true; renderNavStart();
  if (!resume) navSpeak(`規劃到${name}的路線`);
  try {
    const { rt, note } = await pickRoute({ lat: state.loc.lat, lon: state.loc.lon }, dest);
    state.nav = new Navigator(rt, dest, key);
    state.navName = name;
    state.navLast = null;
    saveActive(state.nav);
    document.body.classList.add('nav-on');
    drawRoute();
    setFollow(true);
    const min = Math.max(1, Math.round(rt.duration / 60));
    navSpeak(`${resume ? '繼續' : '開始'}導航到${name}，全程約 ${fmtDist(rt.total)}，大約 ${min} 分鐘${note ? `。${note}` : ''}`);
    navTick(state.loc);
  } catch (e) {
    showAlert({ title: '路線規劃失敗', body: `${e.message || e}（請確認網路）` });
    navSpeak('路線規劃失敗');
  } finally { state.navBusy = false; renderNavStart(); }
}

// 聰明選路：拿幾條路線，用國道／快速公路的即時車速重新估時間，選最快的
// 回傳 { rt, note }；note＝跟另一條比快多少（差 2 分鐘以上才說）
async function pickRoute(from, to) {
  let list;
  try { list = await fetchRoutes(from, to); } catch { list = [await fetchRoute(from, to)]; }
  const roads = state.traffic?.roads;
  for (const r of list) { liveEstimate(r, roads); r.duration = r.liveDur || r.duration; }
  const sorted = [...list].sort((a, b) => a.duration - b.duration);
  const best = sorted[0];
  let note = '';
  if (sorted.length > 1) {
    const second = sorted[1], save = Math.round((second.duration - best.duration) / 60);
    const nb = mainRoadName(best), ns = mainRoadName(second);
    if (save >= 2 && nb && nb !== ns) note = `依目前路況走${nb}，比走${ns}快約 ${save} 分鐘`;
  }
  return { rt: best, note };
}

// 導航語音：總語音開著、而且導航語音開關也開著才唸
function navSpeak(text) { if (state.voice && state.navVoice !== false) speak(text); }
function renderNavVoice() {
  const b = $('#navVoiceBtn');
  if (!b) return;
  b.textContent = state.navVoice ? '🔊' : '🔇';
  b.classList.toggle('off', !state.navVoice);
  b.title = state.navVoice ? '導航語音：開（點一下關掉）' : '導航語音：關（點一下打開）';
}

function stopNav() {
  try { N?.navTrip?.(JSON.stringify({ active: false })); } catch { /* ignore */ }
  state.navExit = null;
  state.nav = null; state.navResume = null; state.navStep = null; state.navOff = false;
  saveActive(null);
  document.body.classList.remove('nav-on');
  $('#navBar').hidden = true;
  drawRoute();
  renderNavStart();
}

// 每筆定位：更新進度、唸轉彎提示、偏離路線就重新規劃
async function navTick(loc) {
  if (!state.nav) {
    if (state.navResume && !state.navBusy) { const a = state.navResume; state.navResume = null; startNav(a.destKey === 'custom' ? a.dest : a.destKey, { resume: true }); }
    return;
  }
  const nav = state.nav;
  const r = nav.update(loc);
  state.navStep = r.cur || null; state.navOff = !!r.off;
  if (r.arrived) { navSpeak(`已抵達${state.navName || PLACE_NAMES[nav.destKey] || '目的地'}`); stopNav(); return; }
  if (r.off && !state.navBusy && Date.now() - (state.navRerouteAt || 0) > 15_000) {
    state.navRerouteAt = Date.now();
    state.navBusy = true;
    renderNavBar({ ...r, rerouting: true });
    try {
      const { rt } = await pickRoute({ lat: loc.lat, lon: loc.lon }, nav.dest);
      if (state.nav === nav) { state.nav = new Navigator(rt, nav.dest, nav.destKey); drawRoute(); navSpeak('已重新規劃路線'); }
    } catch { /* 下次再試 */ } finally { state.navBusy = false; }
    return;
  }
  // 快到要下的交流道（2.5 公里內）：車道畫面標出口車道、副圖看板提醒；2 公里時語音提醒先換車道
  const nx = r.next, roads = state.traffic?.roads;
  const leaving = nx && (nx.type === 'off ramp' || (nx.type === 'fork' && !navRoadFor(nx, roads)));
  if (state.match && leaving && !r.off && r.dist <= 2500) {
    const left = /left/.test(nx.mod || '');
    const to = String(nx.dest || nx.name || '').split(/[,;]/)[0].trim();
    state.navExit = { dist: r.dist, to, left };
    const id = `x${nav.rt.steps.indexOf(nx)}`;
    if (r.dist <= 2050 && r.dist > 600 && !nav.spoken.has(id)) {
      nav.spoken.add(id);
      if (state.voice && !r.say) r.say = `前方${fmtDist(r.dist)}要下交流道${to ? `，往${to}` : ''}，請先換到${left ? '內側' : '外側'}車道`;
    }
  } else state.navExit = null;
  if (r.say) navSpeak(r.say);
  renderNavBar(r);
  // 儀表板／抬頭顯示器：下一個動作、距離、剩餘距離與時間（Android Auto，車子支援才會顯示）
  if (N?.navTrip && !r.off) {
    const nx2 = r.next || {};
    try { N.navTrip(JSON.stringify({ active: true, type: nx2.type || '', mod: nx2.mod || '', exit: nx2.exit || 0, dist: r.dist || 0, text: nx2.text || '', road: nx2.name || '', remain: r.remain || 0, remainDur: r.remainDur || 0, dest: state.navName || '目的地' })); } catch { /* ignore */ }
  }
}

function renderNavBar(r) {
  const bar = $('#navBar');
  bar.hidden = false;
  bar.classList.toggle('off-route', !!(r.off || r.rerouting));
  if (r.off || r.rerouting) {
    setText($('#nbIc'), '⟲'); setText($('#nbDist'), '重新規劃路線…'); setText($('#nbText'), '已偏離路線');
  } else {
    setText($('#nbIc'), r.next.icon || '⬆');
    setText($('#nbDist'), fmtDist(r.dist));
    setText($('#nbText'), r.next.text);
  }
  const eta = new Date(Date.now() + (r.remainDur || 0) * 1000);
  setText($('#nfInfo'), `${fmtDist(r.remain || 0)}・${Math.max(1, Math.round((r.remainDur || 0) / 60))} 分\n抵達 ${eta.toTimeString().slice(0, 5)}`);
}

function drawRoute() {
  const coords = state.nav?.rt.coords || null;
  if (state.gl) { state.gl.setRoute(coords); return; }
  if (!state.map) return;
  state.routeLine?.remove(); state.routeLine = null;
  if (coords) state.routeLine = L.polyline(coords, { renderer: state.canvasRenderer, color: '#3b82f6', weight: 10, opacity: 0.6, interactive: false }).addTo(state.map);
}

// ── 左側面板 ───────────────────────────────────────
function currentSpec() {
  if (state.manual) return state.manual;
  const m = state.match;
  if (m) return { kind: 'road', road: m.road.name, dir: m.dir, vdId: m.point.vdId };
  return null;
}

// 車道動畫只在看得到時才跑（YouTube 蓋住、切到路段／隧道清單時暫停）
function syncAnim() { state.renderer?.pause(state.hiddenByNative || state.idlePaused || state.tab !== 'main'); }

function renderPanel() {
  if (MODE !== 'car' || !$('#panel')) return;
  if (intro.sweep) { intro.panelPending = true; return; } // 甩表那 3 秒不重畫面板（定位更新也先等），甩完補畫
  renderLayerBtn();
  if (NOMAP) {
    renderStrip();
    // 提醒框放在右側標題列下面
    const shh = `${$('#stripHead').offsetHeight}px`;
    if (state.shh !== shh) { state.shh = shh; document.body.style.setProperty('--shh', shh); }
  }
  $('#backAuto').hidden = !state.manual;
  syncAnim();
  if (state.tab === 'main') { $('#viewMain').hidden = false; $('#viewList').hidden = true; renderMain(); }
  else { $('#viewMain').hidden = true; $('#viewList').hidden = false; state.tab === 'road' ? renderRoadList() : renderTunnelList(); renderHeader(); }
}

// 「國1五股楊梅高架道路」這類很長的名字縮短顯示
function shortRoad(name) {
  if (!name) return name;
  return name.replace(/^國\d+(.+高架)$/, '$1'); // 國1五楊高架 → 五楊高架（標誌欄位比較窄）
}

// 高架／平面重疊路段：顯示手動切換按鈕
function renderLayerBtn() {
  const b = $('#layerBtn');
  const info = state.levelInfo;
  // 兩層在 600 公尺內就給手動切換（以前只有幾乎重疊時才有，判錯時沒辦法改）
  const show = !!((info?.ambiguous || info?.near) && state.match && !state.manual);
  b.hidden = !show;
  if (!show) return;
  const toElev = info.layer === 'ground';
  setText(b, toElev ? `⇅ 切到${shortRoad(state.traffic?.roads?.[info.pair.elevated]?.short) || '高架'}` : '⇅ 切到平面');
}

function renderHeader(sec) {
  const spec = currentSpec();
  const rb = $('#rb');
  const m = state.match;
  if (!spec) {
    rb.textContent = '—'; rb.className = 'road-badge none';
    setText($('#hTitle'), state.loc ? '尚未行駛在國道／省道上' : '定位中…');
    setHtml($('#hSub'), state.loc ? '點地圖彩色路段或「隧道」查看路況' : '等待 GPS 訊號');
    return;
  }
  const road = spec.kind === 'tunnel' ? tunnelById(spec.id)?.road : spec.road;
  const r = state.traffic?.roads?.[road];
  rb.textContent = shortRoad(r?.short) || (spec.kind === 'tunnel' ? tunnelById(spec.id)?.roadShort : '—');
  rb.className = `road-badge ${r?.kind === 'highway' ? 'hw' : ''}`;
  if (!sec) sec = state.traffic ? getSection(state.traffic, spec, state.dir) : null;
  const title = sec?.title?.replace(/^\S+\s/, '') || '';
  setText($('#hTitle'), state.manual ? `${title}（查看中）` : title);
  const lv = level(sec?.sum?.avg);
  // 下一個路段（交流道之間）現在要開幾分鐘
  const km0 = !state.manual && state.adv ? state.adv.curKm : null;
  const tt = spec.kind === 'road' && Number.isFinite(km0) ? sectionsAhead(spec.road, spec.dir || state.dir, km0, 1)[0] : null;
  setHtml($('#hSub'), sec ? `${spec.kind === 'tunnel' ? '隧道全段' : '前方 5 公里'}・<b style="--c:${lv?.color || '#fff'}">${lv?.label || '無資料'} ${sec.sum.avg ?? '–'} km/h</b>${tt ? `・⏱ ${esc(tt.name)} ${tt.min} 分` : ''}` : '');
}

function renderMain() {
  let spec = currentSpec();
  const sec0 = spec && state.traffic ? getSection(state.traffic, spec, state.dir) : null;
  renderHeader(sec0);
  if (sec0) { state.lastSpec = spec; }
  // 左下兩顆鍵：停止自動切換後固定在選定的畫面（儀表／國道車道）；車道畫面不在國道時沿用最後一段國道
  const force = state.leftAuto ? null : state.leftMode;
  let sec = sec0;
  if (force === 'city') sec = null;
  else if (force === 'lanes' && !sec0 && state.lastSpec && state.traffic) { spec = state.lastSpec; sec = getSection(state.traffic, spec, spec.dir || state.dir); }
  if (state.leftAuto) state.leftMode = sec0 ? 'lanes' : 'city';
  renderLeftKeys();
  const empty = $('#emptyMsg');
  const wrap = $('.cv-wrap');
  const recEl0 = $('#rec'), rowEl0 = $('#laneRow'), free = $('#freeMsg');
  if (!sec) {
    const ta0 = $('#tunnelAhead');
    if (!state.loc) ta0.hidden = true;
    if (state.loc || carSpeedSeen()) {
      // 平面道路：車道動畫、建議列淡出（版面先不動）→ 淡出完才收起版面；雙圓同時放大到中間
      empty.hidden = true;
      wrap.classList.add('off', 'free');
      free.classList.add('show');
      // 限速一直讀不到時，把原因顯示出來（方便回報）
      // 限速讀不到時不顯示錯誤（只在網址加 ?debug 時顯示，方便除錯）
      const limErr = params.has('debug') && state.limit == null && limits.lastError && !limits.lastOk ? `<br><span style="color:#fbbf24">限速資料讀取失敗：${esc(limits.lastError)}</span>` : '';
      setHtml(free, limErr ? limErr.replace(/^<br>/, '') : ''); // 平常不顯示說明文字（只在 ?debug 顯示限速錯誤）
      // 版面（隧道提醒列、建議列）等雙圓動畫（0.8 秒）跑完、內容都透明了才收起 → 看不到任何跳動
      if (state.renderer || !recEl0.hidden || !ta0.hidden) {
        recEl0.classList.add('fade'); rowEl0.classList.add('fade'); ta0.classList.add('fade');
        if (!state.fadeT) state.fadeT = setTimeout(() => {
          state.fadeT = 0;
          state.renderer?.stop(); state.renderer = null; state.rendererKey = '';
          recEl0.hidden = true; rowEl0.hidden = true; ta0.hidden = true; ta0.classList.remove('fade');
        }, 1000);
      }
      updateBadge(false);
    } else {
      empty.hidden = false;
      setHtml(empty, !state.traffic ? '載入路況中…' : `等待 GPS 定位…${diagHtml()}`);
      recEl0.hidden = true; rowEl0.hidden = true;
      free.classList.remove('show');
      $('#spdBadge').hidden = true; state.clu?.hideNow(); state.cluMode = null;
    }
    return;
  }
  // 上了國道／快速道路：雙圓縮到動畫右上角，建議列與車道動畫淡入
  if (state.fadeT) { clearTimeout(state.fadeT); state.fadeT = 0; }
  empty.hidden = true;
  free.classList.remove('show');
  wrap.classList.remove('free');
  fadeShow(recEl0); fadeShow(rowEl0);
  const { lanes } = sec.sum;
  const n = sec.sum.laneCount || Math.max(2, ...lanes.map((l) => l.laneId + 1));
  // 出口／加速車道（外側多出來的車道）：車速只看目前位置那支偵測器
  const aux0 = sec.openRoad ? sec.sum.aux : null;
  const p0 = sec.segments?.[0];
  // 路肩：依高公局開放路肩時段表（開放＝畫成路肩車道、有車速；不在時段內＝整條淡紅色、不能走），
  //      不在表內但偵測器量到路肩有車在跑也算開放
  const shKm = !state.manual && state.adv ? state.adv.curKm : p0?.km;
  const shRoad = spec.kind === 'road' ? spec.road : null, shDir = spec.dir || state.dir;
  const sched = sec.openRoad && shRoad ? shoulderAt(shRoad, shDir, shKm) : null;
  const asLane = sec.openRoad && shRoad ? shoulderAsLane(shRoad, shDir, shKm) : null;
  const vdSh = sec.openRoad ? sec.sum.shoulder ?? null : null;
  const r1 = (v) => (v == null ? null : Math.round(v));
  const mainSpeed = (i) => r1(lanes.find((l) => l.laneId === i)?.avgSpeed);
  const vdLane = (i) => r1((p0?.lanes.find((l) => l.laneId === i) || p0?.extra?.find((l) => l.laneId === i))?.speed);

  // ── 每條車道：{ k: M 主線／X 出口／E 匯入／A 縮減／B 往國3／S 路肩, v: 車速, closed } ＋ 車道之間的線 ──
  let view, lines, rec;
  const prof = sec.openRoad && shRoad ? profileHere(shRoad, shDir, shKm) : null;
  if (prof) {
    // 實地車道配置：主線用偵測器各車道平均車速，其他車道用目前位置偵測器多出來的車道
    let mi = 0, xi = prof.kinds.filter((k) => k === 'M').length;
    const nMain = xi;
    view = prof.kinds.map((k, i) => {
      if (k === 'M') return { k, v: mainSpeed(mi++), d: prof.dest?.[i] || null };
      if (k === 'S') return sched?.open ? { k, v: vdSh ?? vdLane(xi++) } : { k, v: null, closed: true };
      return { k, v: vdLane(xi++) };
    });
    lines = prof.lines;
    // 建議只在主線車道之間比
    const ms = view.slice(0, nMain).map((x, i) => ({ i, v: x.v })).filter((x) => x.v != null);
    if (nMain >= 2 && ms.length >= 2) {
      const best = ms.reduce((a, b2) => (b2.v > a.v ? b2 : a)), worst = ms.reduce((a, b2) => (b2.v < a.v ? b2 : a));
      const diff = best.v - worst.v;
      rec = diff >= 5 ? { laneId: best.i, diff } : { laneId: null, diff, text: '各車道車速差不多，維持目前車道即可' };
    } else rec = ms.length ? { laneId: null, diff: 0, text: nMain < 2 ? '此路段單向只有 1 個主線車道' : '目前只有 1 個車道有偵測資料' } : null;
  } else {
    const thr0 = aux0 ? aux0.from : n;
    // 路肩只在「開放路肩路段」畫出來（例如國1南下汐止～內湖沒有開放路肩 → 只畫主線車道；內湖之後才有路肩）
    const shState = sched ? (sched.open ? 'open' : 'closed') : !asLane && vdSh != null ? 'open' : null;
    view = Array.from({ length: n }, (_, i) => (i >= thr0 ? { k: aux0.kind === 'exit' ? 'X' : aux0.kind === 'merge' ? 'E' : 'A', v: vdLane(i) } : { k: 'M', v: mainSpeed(i) }));
    if (shState) view.push(shState === 'open' ? { k: 'S', v: vdSh } : { k: 'S', v: null, closed: true });
    lines = view.slice(1).map((x, i) => (x.k === 'S' ? 's' : x.k !== 'M' && view[i].k === 'M' ? 'D' : 'd'));
    rec = sec.sum.recommend;
  }
  const kinds = view.map((x) => x.k);
  const thr = kinds.filter((k) => k === 'M').length;  // 主線車道數（車道名稱用）
  // 導航中快到要下的交流道：建議改成出口車道（有實地配置的出口車道就用它，沒有就用最外側車道）
  const nex = sec.openRoad && !state.manual ? state.navExit : null;
  if (nex) {
    const xi0 = nex.left ? -1 : kinds.indexOf('X');
    const idx = xi0 >= 0 ? xi0 : nex.left ? 0 : Math.max(0, thr - 1);
    rec = { laneId: idx, diff: 0, exit: true, exitLane: xi0 >= 0 };
  }
  // 車道級導航：分流路段（車道標了往平面／高架／快速）照導航路線標出要走的車道，第一次遇到時語音提醒
  const lnav = !nex && sec.openRoad && !state.manual ? laneNavFor(view) : null;
  if (lnav) {
    rec = { laneId: lnav.idxs[Math.floor((lnav.idxs.length - 1) / 2)], diff: 0, laneNav: true, idxs: lnav.idxs, text: lnav.text };
    const key = `${shRoad}|${shDir}|${prof?.seg?.from}`;
    if (state.laneNavSaid !== key) { state.laneNavSaid = key; navSpeak(lnav.text); }
  }
  const lanesAll = view.map((x) => x.v);
  const shState = kinds[kinds.length - 1] === 'S' ? (view[view.length - 1].closed ? 'closed' : 'open') : null;
  // 出口／匯入標誌與匝道：第一段連續的 X（出口）或 E（匯入）
  const xFrom = kinds.findIndex((k) => k === 'X' || k === 'E');
  let aux = null;
  if (xFrom >= 0) { let e = xFrom; while (kinds[e + 1] === kinds[xFrom]) e++; aux = { from: xFrom, n: e - xFrom + 1, kind: kinds[xFrom] === 'X' ? 'exit' : 'merge' }; }
  // 沿路前進時偵測點會一直換，不要因此重建動畫（會閃一下、也耗效能）
  const dest = view.some((x) => x.d) ? view.map((x) => x.d || null) : null;
  const guide = prof?.guide || null;
  const key = `${spec.kind}|${spec.kind === 'tunnel' ? spec.id : spec.road}|${spec.dir}|${kinds.join('')}|${lines.join('')}|${shState}|${sec.openRoad}|${sec.noLaneChange}|${dest ? dest.join(',') : ''}|${guide ? 'g' : ''}`;
  // 從平面道路剛上來：先讓雙圓縮到右上角，再建立車道動畫
  // （其餘文字內容照常填好，只有車道動畫延後建立）
  if ((key !== state.rendererKey || !state.renderer) && wrap.classList.contains('off') && !state.rendererPending && !state.rendererGo) {
    state.rendererPending = true;
    // 雙圓縮小動畫 0.8 秒跑完才建立車道動畫並淡入（建立動畫要花一點時間，放在移動中會掉一格）
    setTimeout(() => { state.rendererPending = false; state.rendererGo = true; renderMain(); state.rendererGo = false; }, 920);
  }
  // 模擬實景：在高架上／在高架橋下方的平面道路（自動跟隨時才知道在哪一層）
  const li = !state.manual ? state.levelInfo : null;
  const scene0 = sec.openRoad && li ? { ...sec.scene, elevated: li.layer === 'elevated' || undefined, overhead: (li.layer === 'ground' && li.ambiguous) || undefined } : sec.scene;
  // 天氣：晴天有太陽、陰天灰雲、下雨有雨絲（依手機位置查的天氣）
  const wx = sec.openRoad ? currentWeather() : null;
  const scene = wx ? { ...scene0, weather: wx } : scene0;
  if (state.rendererPending) { /* 等雙圓動畫跑完 */ }
  else if (key !== state.rendererKey || !state.renderer) {
    state.renderer?.stop();
    state.renderer = new TunnelRenderer($('#lanesCv'), { lanes: lanesAll, kinds, lines, dest, guide, shoulder: !!shState, shoulderClosed: shState === 'closed', aux, levels: level, noLaneChange: sec.noLaneChange, recommendLane: rec?.laneId ?? null, openRoad: sec.openRoad, scene, maxFps: 30 });
    syncAnim();
    state.renderer.start();
    state.rendererKey = key;
    // 下一個畫面再拿掉 off → 淡入
    requestAnimationFrame(() => requestAnimationFrame(() => { if (state.renderer) wrap.classList.remove('off'); }));
  } else { state.renderer.setScene(scene); state.renderer.setLanes(lanesAll, rec?.laneId ?? null); wrap.classList.remove('off'); }
  // 事故／施工封閉的車道：畫成紅色封閉
  if (state.renderer) state.renderer.setClosed(sec.openRoad && shRoad && !state.manual ? closedHere(shRoad, shDir, shKm, view) : []);
  updateBadge(!!state.loc);

  const recEl = $('#rec');
  if (!rec) { setCls(recEl, 'rec same'); setText(recEl, '此路段目前沒有車道資料'); }
  else if (rec.laneId == null) { setCls(recEl, 'rec same'); setText(recEl, `➖ ${rec.text}`); }
  else if (rec.laneNav) { setCls(recEl, 'rec lane-nav'); setText(recEl, `🧭 ${rec.text}`); }
  else if (rec.exit) { setCls(recEl, 'rec exit'); setText(recEl, `⬇ ${fmtDist(nex.dist)}後下交流道・請靠${nex.left ? '內側' : '外側'}車道`); }
  else { setCls(recEl, `rec ${sec.noLaneChange ? 'warn' : ''}`); setText(recEl, `✅ 建議 ${laneName(rec.laneId, thr)}（+${rec.diff}）`); }

  // 下排車道格子：主線一條一格（建議車道整塊亮黃色），出口／匯入／往國3 等相鄰同類合成一格，路肩一格
  const recId = rec?.laneId ?? null;
  const row = $('#laneRow');
  row.classList.toggle('has-rec', recId != null);
  const groups = [];
  view.forEach((x, i) => { const g = groups[groups.length - 1]; if (x.k !== 'M' && x.k !== 'S' && g && g.k === x.k) g.idx.push(i); else groups.push({ k: x.k, idx: [i] }); });
  const tiles = groups.length;
  const ln = (i) => (tiles > 4 ? laneName(i, thr).replace('車道', '') : laneName(i, thr));
  const KIND = { X: ['aux exit', '↘ 出口', '下匝道'], E: ['aux merge', '↗ 匯入', '匯入'], A: ['aux drop', '⇠ 縮減', '前方縮減'], B: ['aux n3', '國3', '往國3'] };
  setHtml(row, groups.map((g) => {
    const i = g.idx[0], s0 = view[i].v;
    if (g.k === 'M') {
      const lv = level(s0), isRec = recId === i;
      const nm = view[i].d ? (tiles > 4 ? DEST_SHORT[view[i].d] || view[i].d : DEST_NAME[view[i].d] || view[i].d) : ln(i);
      if (rec?.laneNav && rec.idxs.includes(i)) return `<div class="lane nav-lane ${view[i].d ? `dest dest-${DEST_CLS[view[i].d] || 'x'}` : ''}" style="--c:${lv?.color || '#64748b'}"><div class="n">🧭 ${nm}</div><div class="s">${s0 ?? '–'}<small> 走這條</small></div></div>`;
      if (isRec && rec?.exit) return `<div class="lane rec-l my-exit" style="--c:${lv?.color || '#64748b'}"><div class="n">⬇ 靠這條下</div><div class="s">${s0 ?? '–'}<small> ${fmtDist(nex.dist)}</small></div></div>`;
      return `<div class="lane ${isRec ? 'rec-l' : ''} ${view[i].d ? `dest dest-${DEST_CLS[view[i].d] || 'x'}` : ''}" style="--c:${lv?.color || '#64748b'}"><div class="n">${isRec ? `⬆ ${nm}` : nm}</div><div class="s">${s0 ?? '–'}<small> ${isRec ? '建議' : lv?.label || ''}</small></div></div>`;
    }
    if (g.k === 'S') return view[i].closed ? '<div class="lane shoulder closed"></div>' : `<div class="lane shoulder"><div class="n">${tiles > 4 ? '路肩' : '路肩開放'}</div><div class="s">${s0 ?? '–'}<small> 路肩</small></div></div>`;
    const vs = g.idx.map((j) => view[j].v).filter((v) => v != null);
    const av = vs.length ? Math.round(vs.reduce((a, b2) => a + b2, 0) / vs.length) : null;
    const [cls, nm, sub] = KIND[g.k];
    if (g.k === 'X' && rec?.exit && g.idx.includes(recId)) return `<div class="lane ${cls} my-exit"><div class="n">⬇ 你的出口</div><div class="s">${av ?? '–'}<small> ${fmtDist(nex.dist)}</small></div></div>`;
    return `<div class="lane ${cls}"><div class="n">${nm}${g.idx.length > 1 ? ` ×${g.idx.length}` : ''}</div><div class="s">${av ?? '–'}<small> ${sub}</small></div></div>`;
  }).join(''));

  // ── 副圖電子看板（左邊，取代原本的提醒列）：前方門架看板 ＞ 區間測速 ＞ 事故 ＞ 降速 ＞ 隧道禁止變換車道 ＞ 3 公里內的隧道
  //    有內容時取代綠色「建議」列（下排車道格子仍有黃色建議）；沒有就顯示建議列
  const ta = $('#tunnelAhead');
  ta.hidden = true;
  const adv = !state.manual ? state.adv : null;
  const L = (t, c = '') => ({ t, c });
  let led = null;
  const cb = !NOMAP && !state.manual ? state.cmsBest : null;
  const cam = !state.manual ? state.camAhead : null;
  if (cam && !nex) {
    const over = cam.lim && cam.kmh > cam.lim;
    led = { tag: ['測速', '照相'], lines: [L(`${fmtDist(Math.max(50, Math.round(cam.dist / 50) * 50))}後 測速照相`, 'red'), L(cam.lim ? `限速 ${cam.lim}${over ? ' 請減速' : ''}` : '請注意車速', over ? 'red' : 'am')] };
  } else if (nex) {
    led = { tag: ['下', '交流道'], lines: [L(`${fmtDist(nex.dist)}後 下交流道`, 'green'), L(`${nex.to ? `往${nex.to} ` : ''}請靠${nex.left ? '內側' : '外側'}車道`, 'am')] };
  } else if (rec?.laneNav) {
    led = { tag: ['導航'], lines: [L(rec.text, 'green')] };
  } else if (cb) {
    // 距離不明（例如不在國道上、看板沒有里程）就只寫「看板」，不會出現「前方 NaN 公尺」
    const near = !Number.isFinite(cb.d) || cb.d < 0.15;
    led = { tag: [near ? '看板' : `前方`, near ? '' : fmtAhead(cb.d), near ? '' : '看板'].filter(Boolean), lines: cb.c.lines.slice(0, 3).map((t) => L(t, cmsColor(t))) };
  } else if (adv?.inZone || adv?.zone) {
    const zz = adv.inZone || adv.zone;
    led = adv.inZone
      ? { tag: ['區間', '測速'], lines: [L(`區間測速中 限速 ${zz.z.limit}`, 'am'), L(`剩 ${zz.left.toFixed(1)} 公里`, 'am')] }
      : { tag: ['區間', '測速'], lines: [L(`${Math.max(100, Math.round(zz.dist * 10) * 100)} 公尺後 區間測速`, 'am'), L(`全長 ${zz.len.toFixed(1)} 公里 限速 ${zz.z.limit}`, 'am')] };
  } else if (adv?.incident && (adv.incident.inside || adv.incident.dist <= 5)) {
    const { e, dist, inside } = adv.incident;
    const what = e.name || e.type || '事件';
    const bl = blockedText(e.blockage);
    led = { tag: [/施工/.test(what + e.type) ? '施工' : /事故|故障/.test(what + e.type) ? '事故' : '注意'], lines: [L(inside ? `目前在${what}路段` : `${fmtAhead(dist)}後 ${what}`, 'red'), L(bl ? `${bl}封閉 請提早變換車道` : '請減速注意', 'am')] };
  } else if (adv?.slow && adv.slow.dist <= 3) {
    const sl = adv.slow;
    // 「內側降到 45・建議中線/外側」：最慢車道與速度差不多的好車道
    const ls = [...sl.sum.lanes].sort((a, b) => a.avgSpeed - b.avgSpeed);
    const best = ls[ls.length - 1].avgSpeed;
    const good = ls.filter((l) => l.avgSpeed >= best - 3 && l.avgSpeed >= ls[0].avgSpeed + 8).sort((a, b) => a.laneId - b.laneId);
    const nm = (id) => laneName(id, sl.sum.laneCount).replace('車道', '');
    led = { tag: ['降速'], lines: [L(`${fmtAhead(sl.dist)}後 ${nm(ls[0].laneId)}降到 ${ls[0].avgSpeed}`, 'red'), L(`建議 ${good.map((l) => nm(l.laneId)).join('／') || nm(sl.sum.recommend.laneId)}`, 'green')] };
  } else if (adv?.tunnel) {
    const { t, dist, d } = adv.tunnel;
    led = { tag: ['隧道'], lines: [L(`${dist.toFixed(1)} 公里後 ${t.name}`, 'am'), L(`禁止變換車道 請先換到${d.recommend.laneId != null ? laneName(d.recommend.laneId, d.laneCount) : '任一車道'}`, 'am')] };
  } else {
    const nt = !state.manual && state.match ? nextTunnels(state.match, 3)[0] : null;
    if (nt) {
      const lv = level(nt.d?.avg);
      const c = !lv ? 'am' : nt.d.avg >= 60 ? 'green' : nt.d.avg >= 40 ? 'am' : 'red';
      led = { tag: ['隧道'], lines: [L(`${nt.dist > 0.2 ? `前方 ${nt.dist.toFixed(1)} 公里` : '目前在'} ${nt.t.name}`, 'am'), L(`${lv?.label || '無資料'} ${nt.d?.avg ?? '–'} km/h${nt.d?.recommend?.laneId != null ? ` 建議${laneName(nt.d.recommend.laneId, nt.d.laneCount)}` : ''}`, c)] };
    }
  }
  const lb = $('#ledBoard');
  if (led) {
    setHtml($('#lbTag'), led.tag.map(esc).join('<br>'));
    setHtml($('#lbText'), led.lines.map((l) => `<div class="${l.c}">${esc(l.t)}</div>`).join(''));
    lb.hidden = false;
    $('#rec').hidden = true;
    // 記下看板高度：左側模塊底部永遠預留這麼高的空間，看板突然出現時不會蓋到模塊內容
    const h = lb.offsetHeight + 6;
    if (h > 20 && h > (state.ledRes || 0)) { state.ledRes = h; document.documentElement.style.setProperty('--ledres', `${h}px`); state.clu?.layout(); state.pages?.layout(); }
  } else lb.hidden = true;
}

// 導航路線往國 3（福爾摩沙高速公路）：汐止系統分岔處只顯示往國 3 的車道
// ── 事故／施工封閉的車道（高公局 1968 事件的「阻斷車道代碼」）──
// 代碼每一碼一個位置：第 1 碼內側路肩、中間依序是第 1、2、3…車道、最後一碼外側路肩；1＝封閉
// （對應方式以高公局事件資料推定，設定頁「事件原始資料」可以對照現場確認）
function blockedOf(code) {
  if (!/^[01]{3,}$/.test(code || '')) return null;
  const d = [...code].map(Number);
  return { lanes: d.slice(1, -1).map((x, i) => (x ? i : -1)).filter((i) => i >= 0), outer: !!d[d.length - 1] };
}
function blockedText(code) {
  const b = blockedOf(code);
  if (!b) return '';
  const parts = b.lanes.map((i) => `第${i + 1}車道`);
  if (b.outer) parts.push('路肩');
  return parts.join('、');
}
// 目前位置往前 800 公尺內封閉的車道 → 畫面上的車道索引
function closedHere(road, dir, km, view) {
  const tr = state.traffic;
  if (!tr?.incidents?.length || !Number.isFinite(km)) return [];
  const S = dir === 'S', mains = view.map((x, i) => (x.k === 'M' ? i : -1)).filter((i) => i >= 0);
  const out = new Set();
  for (const e of tr.incidents) {
    if (e.ended || e.road !== road || e.group !== dir) continue;
    const a = Math.min(e.fromKm, e.toKm ?? e.fromKm), b = Math.max(e.fromKm, e.toKm ?? e.fromKm);
    const lo = S ? km - 0.2 : km - 0.8, hi = S ? km + 0.8 : km + 0.2;   // 封閉路段在前方 800 公尺內才畫（更遠的由看板先提醒）
    if (b < lo || a > hi) continue;
    const bl = blockedOf(e.blockage);
    if (!bl) continue;
    for (const i of bl.lanes) if (mains[i] != null) out.add(mains[i]);
    if (bl.outer && view[view.length - 1]?.k === 'S') out.add(view.length - 1);
  }
  return [...out];
}

// 車道往哪裡（下排格子的名稱）
const DEST_NAME = { 平面: '往平面國1', 高架: '往高架', 快速: '往64・65' };
const DEST_SHORT = { 平面: '平面', 高架: '高架', 快速: '64・65' };
const DEST_CLS = { 平面: 'g', 高架: 'e', 快速: 'k' };
const XIWU = '國道1號汐止五股高架道路';

// 目前位置的實地車道配置（含：往國 3、平面／高架還分不出來、五股分岔往平面或往五楊）
function profileHere(road, dir, km) {
  if (road === XIWU) state.xiwuAt = Date.now();
  const li = state.levelInfo;
  const unsure = !!(li?.ambiguous && li.src === 'nearest');
  const branch = navXiwuBranch();
  // 從汐五高架下來往平面國 1 的匝道（GPS 已經對到平面國 1）：沿用汐五高架的「往平面」配置
  if (road === '國道1號' && dir === 'S' && km > 31.5 && km <= 32.7 && Date.now() - (state.xiwuAt || 0) < 180e3) {
    return laneProfileAt(XIWU, 'S', km, { branch: 'ground' });
  }
  return laneProfileAt(road, dir, km, { n3: navToN3(), unsure, branch });
}
// 導航路線決定五股分岔走哪邊：往五楊高架 → elev；往平面國 1／64／65 → ground；沒導航 → null（顯示 5 車道）
function navXiwuBranch() {
  if (!state.nav || state.navOff) return null;
  const st = state.nav.rt.steps, cur = state.navStep;
  const i = cur ? st.indexOf(cur) : -1;
  const next = st.slice(Math.max(0, i), i + 4).map((x) => x.name || '').join('｜');
  if (/五股楊梅|五楊/.test(next)) return 'elev';
  if (/中山高速公路|國道1號|64|65|快速/.test(next)) return 'ground';
  return null;
}

// 導航接下來要去哪一層／哪條路 → 分流路段該走哪幾條車道
// view：目前的車道（含 d＝往哪裡）；回傳 { idxs, text } 或 null
const DEST_SAY = { 平面: '平面國1', 高架: '高架', 快速: '64、65快速道路' };
function laneNavFor(view) {
  if (!state.nav || state.navOff || !view.some((x) => x.d)) return null;
  const st = state.nav.rt.steps, cur = state.navStep;
  const i = cur ? st.indexOf(cur) : -1;
  const next = st.slice(i + 1, i + 5).map((x) => x.name || '').join('｜');
  let want = null;
  if (/五股楊梅|汐止五股|高架/.test(next)) want = '高架';
  else if (/台64|台65|64|65|快速/.test(next)) want = '快速';
  else if (/中山高速公路/.test(next)) want = '平面';
  if (!want) return null;
  let idxs = view.map((x, j) => (x.k === 'M' && x.d === want ? j : -1)).filter((j) => j >= 0);
  // 沒標的車道＝直行原本這條路（例如平面國 1 上，右 2 條往高架、其他是平面）
  if (!idxs.length && want === '平面') idxs = view.map((x, j) => (x.k === 'M' && !x.d ? j : -1)).filter((j) => j >= 0);
  const mains = view.filter((x) => x.k === 'M').length;
  if (!idxs.length || idxs.length >= mains) return null;
  const side = idxs[0] === 0 ? '左邊' : idxs[idxs.length - 1] >= mains - 1 ? '右邊' : '中間';
  return { idxs, text: `往${DEST_SAY[want]}請走${side}${idxs.length > 1 ? ` ${idxs.length} 條` : '那條'}車道` };
}

function navToN3() {
  if (!state.nav || state.navOff) return false;
  const st = state.nav.rt.steps, cur = state.navStep;
  const i = cur ? st.indexOf(cur) : -1;
  return st.slice(Math.max(0, i), i + 3).some((x) => /福爾摩沙|國道3號/.test(x.name || ''));
}

// 看板文字顏色：壅塞／事故 → 紅；順暢 → 綠；其他 → 琥珀色（像真的看板）
function cmsColor(t) { return /壅塞|事故|封閉|車禍|故障|施工|慢|回堵/.test(t) ? 'red' : /順暢/.test(t) ? 'green' : 'am'; }

// ── 時速＋限速雙圓 ──
// big = 平面道路時放在左側中間；small = 有車流畫面時縮在動畫右上角。用 transform 動畫移動／縮放
// 元素出現時淡入：先帶著透明 class 顯示，等兩個畫面（瀏覽器記住「透明」狀態）再拿掉 → 觸發淡入。
// 同一個畫面內被重畫多次也不會提早拿掉（之前的問題：直接全亮出現）
// 改 class 時保留淡入淡出狀態（直接設 className 會把 fade 洗掉 → 元件瞬間全亮）
function setCls(el, cls) {
  const f = el.classList.contains('fade');
  if (el.className !== cls + (f ? ' fade' : '')) { el.className = cls; if (f) el.classList.add('fade'); }
}

function fadeShow(el) {
  if (el.hidden) {
    el.classList.add('fade');
    el.hidden = false;
    el._fadeIn = true;
    requestAnimationFrame(() => requestAnimationFrame(() => { el._fadeIn = false; el.classList.remove('fade'); }));
  } else if (!el._fadeIn && el.classList.contains('fade')) {
    el.classList.remove('fade');   // 從「正在淡出」回來：直接淡回來
  }
}

function updateBadge(small) {
  const b = $('#spdBadge'), clu = state.clu;
  // 有車輛車速時一律用車速（每秒最多 10 次，跟儀表一致；GPS 還沒定位、訊號弱、進隧道都照樣顯示）
  const fromCar = carSpeedFresh() || (!state.loc && carSpeedSeen());
  if (!state.loc && !fromCar) { b.hidden = true; clu?.hideNow(); state.cluMode = null; return; }
  const fast = fromCar ? obdSpd.now(performance.now()) : null;    // OBD 車速（校正過）：比 Android Auto 即時
  const ms = fast ? fast.v / 3.6 : fromCar ? state.carSpd.v : state.loc.speed;
  const kmh = ms != null ? Math.round(ms * 3.6) : null;
  b.classList.toggle('from-car', !!fromCar);
  setText($('#spdUnit'), fromCar ? 'km/h 車' : 'km/h');
  const lim = state.limit;
  b.classList.toggle('nolim', lim == null);
  if (lim != null) { setText($('#limNum'), String(lim)); $('#spdLim').classList.toggle('w3', lim >= 100); }
  b.classList.toggle('over', lim != null && kmh != null && kmh > lim);
  b.classList.toggle('g-near', lim != null && kmh != null && kmh <= lim && kmh > lim - 5);
  b.classList.toggle('g-ok', lim != null && kmh != null && kmh <= lim - 5);
  if (lim != null) $('#gLimit').style.transform = `rotate(${(-135 + (Math.min(160, lim) / 160) * 270).toFixed(1)}deg)`;
  const first = state.cluMode == null;
  if (clu) {
    clu.setLimit(lim);
    clu.setOver(lim != null && kmh != null && kmh > lim);
    if (obdFresh('ambient', 60_000)) clu.setTemp(state.obd.ambient);   // 車子量的外氣溫度優先
    else if (state.loc) clu.setTemp(outsideTemp(state.loc, (c) => { if (!obdFresh('ambient', 60_000)) clu.setTemp(c); }));
  }
  // 數字與光條像儀表指針一樣平滑追上新車速（一個數字一個數字走）
  setGaugeTarget(ms != null ? ms * 3.6 : null, first, fast ? fast.t : fromCar ? state.carSpd.t : state.loc?.tp ?? state.loc?.t, !!fast);
  const mode = small ? 'lanes' : 'city';
  if (!clu) { // 沒有儀表板（保險）：照舊只用雙圓
    state.badgeSmall = small; b.hidden = false; placeBadge(); return;
  }
  if (first) {
    state.cluMode = mode; state.badgeSmall = small;
    if (small) { clu.hideNow(); showBadgeNow(); } else { b.hidden = true; clu.showNow(); }
    return;
  }
  if (state.cluMode !== mode) {
    // 上／下國道切換：這一刻畫面很多東西同時改變，要重畫一次；等兩個畫面後才開始動畫，第一格不會「跳」
    state.cluMode = mode; state.badgeSmall = small;
    clearTimeout(state.badgeMoveT);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      state.badgeMoveT = setTimeout(() => {
        if (state.cluMode !== mode) return;
        if (small) clu.toLanes(badgeGeom(), () => { if (state.cluMode === 'lanes') showBadgeNow(); });
        else { b.hidden = true; clu.fromLanes(badgeGeom()); }
      }, 0);
    }));
    return;
  }
  if (small && !b.hidden) placeBadge();
  syncPages();
}
function showBadgeNow() {
  const b = $('#spdBadge');
  b.classList.add('noanim');
  b.hidden = false;
  placeBadge();
  requestAnimationFrame(() => requestAnimationFrame(() => b.classList.remove('noanim')));
}
// 車道畫面右上角雙圓的位置（跟 placeBadge 的國道模式同一套算法）
function badgeGeom() {
  const vm = $('#viewMain'), wrap = $('.cv-wrap'), b = $('#spdBadge');
  const W = vm.clientWidth, H = vm.clientHeight;
  const D = Math.max(60, Math.round(Math.min(H * 0.55, (W - 28) / 2.12, 190)));
  const two = !b.classList.contains('nolim');
  const d = Math.max(38, Math.min(60, H * 0.16)), sc = d / D;
  const bw = two ? D * 2.12 : D;
  const x = wrap.offsetLeft + wrap.clientWidth - 8 - bw * sc, y = wrap.offsetTop + 8;
  return { cur: { cx: x + d / 2, cy: y + d / 2, d }, lim: two ? { cx: x + (D * 1.12 + D / 2) * sc, cy: y + d / 2, d } : null };
}

// ── 時速錶平滑顯示 ──
// 車速（車子每秒送 10 次、GPS 每秒 1 次）是「量測值」。畫面每一格：
// 1. 依最近的加減速趨勢往前推估「現在」的車速（補上兩筆資料之間的空檔，不會有延遲感）
// 2. 顯示值往推估值追，但數字一次只走 1：一個數字一個數字往上加、往下降，不會跳號
// 3. 減速度（公尺/秒²）換算煞車力道，給儀表右側的煞車弧
const gauge = { shown: null, disp: null, v: null, slope: 0, at: 0, st: null, buf: [], raf: 0, last: 0, brk: 0, fast: false };
// 車子送到 App 的車速大約慢 0.6 秒（車機 → Android Auto → 手機），而且約每秒才一筆：
// 用最近 2 秒的資料算加減速趨勢，往前多推 LEAD 秒，數字就會跟儀表板同步
const GAUGE_LEAD = 0.6, GAUGE_WIN = 1.3, GAUGE_AHEAD = 1.2, OBD_LEAD = 0.1;   // 落後補償、趨勢取樣範圍、最多往前推幾秒（實車影片比對調出來的）
function setGaugeTarget(kmh, jump, sampleT, fast = false) {
  const now = performance.now();
  if (fast !== gauge.fast) { gauge.fast = fast; gauge.buf = []; gauge.st = null; }   // 換來源：兩種車速的延遲不同，趨勢重新算
  if (kmh == null) { gauge.shown = null; gauge.disp = null; gauge.v = null; gauge.slope = 0; gauge.buf = []; gauge.st = null; drawGauge(); tellSpeed(); return; }
  // 同一筆資料重複送進來（例如 GPS 更新時順便重畫）不算新資料，不然趨勢會被拉成 0、推估也會重來
  if (sampleT != null && sampleT === gauge.st && !jump) { if (!gauge.raf) { gauge.last = now; gauge.raf = requestAnimationFrame(gaugeStep); } return; }
  gauge.st = sampleT ?? now;
  const buf = gauge.buf;
  buf.push({ t: now / 1000, v: kmh });
  while (buf.length > 2 && now / 1000 - buf[0].t > GAUGE_WIN) buf.shift();
  if (buf.length > 8) buf.shift();
  // 加減速趨勢：最近 2 秒內的資料做直線回歸（比只看兩筆穩定）
  let slope = 0;
  if (buf.length >= 2 && buf[buf.length - 1].t - buf[0].t > 0.25) {
    const n = buf.length, mt = buf.reduce((a, x) => a + x.t, 0) / n, mv = buf.reduce((a, x) => a + x.v, 0) / n;
    let num = 0, den = 0;
    for (const x of buf) { num += (x.t - mt) * (x.v - mv); den += (x.t - mt) ** 2; }
    slope = den > 0 ? num / den : 0;
  }
  if (kmh <= 0.5) slope = 0;                       // 停住了
  gauge.slope = Math.max(-60, Math.min(40, slope));
  gauge.v = kmh; gauge.at = now;
  if (gauge.shown == null || jump) { gauge.shown = kmh; gauge.disp = Math.round(kmh); drawGauge(); }
  if (!gauge.raf) { gauge.last = now; gauge.raf = requestAnimationFrame(gaugeStep); }
}
function gaugeTarget(t) {
  if (gauge.v <= 0.5) return 0;
  const age = (t - gauge.at) / 1000;
  // 最多往前推 GAUGE_AHEAD 秒；超過 1.2 秒沒有新車速（車子沒再送）就不再相信趨勢，0.8 秒內退回最後一筆
  const fade = age <= 1.2 ? 1 : Math.max(0, 1 - (age - 1.2) / 0.8);
  const ahead = Math.min(age + (gauge.fast ? OBD_LEAD : GAUGE_LEAD), GAUGE_AHEAD) * fade;
  return Math.max(0, gauge.v + gauge.slope * ahead);
}
// 儀表上現在的數字告訴原生端：低速後鏡頭用同一個數字判斷，看到多少就是多少
function tellSpeed() {
  if (!N?.shownSpeed) return;
  const now = performance.now(), v = gauge.disp == null ? -1 : Math.max(0, gauge.disp);
  if (v === gauge.told && now - gauge.toldAt < 800) return;
  gauge.told = v; gauge.toldAt = now;
  N.shownSpeed(v);
}
function gaugeStep(t) {
  gauge.raf = 0;
  if (gauge.v == null || gauge.shown == null) return;
  const dt = Math.min(0.1, Math.max(0, (t - gauge.last) / 1000));
  gauge.last = t;
  let target = gaugeTarget(t);
  // 加速中不往回掉、減速中不往上跳（新資料跟推估差一點點時先停住，等車速追上來）
  if (gauge.slope > 0.5 && target < gauge.shown && gauge.shown - target < 1.5) target = gauge.shown;
  if (gauge.slope < -0.5 && target > gauge.shown && target - gauge.shown < 1.5) target = gauge.shown;
  if (state.hiddenByNative) {       // 後鏡頭蓋著：不用畫，只把數字算好
    gauge.shown = target; gauge.disp = Math.round(target); gauge.brk = 0;
    tellSpeed();
    if (t - gauge.at < 2200) gauge.raf = setTimeout(() => gaugeStep(performance.now()), 100);
    return;
  }
  const d = target - gauge.shown;
  // 追趕速度：差越多追越快，但每一格最多 0.9（數字一定一個一個走）
  const rate = Math.max(3, Math.abs(d) / 0.15);
  gauge.shown += Math.sign(d) * Math.min(Math.abs(d), rate * dt, 0.9);
  // 顯示的整數：超過半格多一點才換（不會在兩個數字間閃），一次只換 1
  if (gauge.disp == null) gauge.disp = Math.round(gauge.shown);
  else if (gauge.shown > gauge.disp + 0.6) gauge.disp += 1;
  else if (gauge.shown < gauge.disp - 0.6) gauge.disp -= 1;
  // 煞車力道：減速度 0～4.5 m/s² 對應 0～滿；放開後慢慢退
  // 有加速度感測器：減速中就用感測器量到的加速度（踩下去馬上反應）；沒有就用車速變化推算
  const dec = motionFresh() && gauge.slope < -0.3 ? motion.m : Math.max(0, -gauge.slope) / 3.6;
  const want = gauge.v < 1 ? 0 : Math.min(1, Math.max(0, (dec - 0.4) / 4.1));
  gauge.brk += (want - gauge.brk) * Math.min(1, dt * (want > gauge.brk ? 7 : 2.5));
  drawGauge();
  tellSpeed();
  const age = (t - gauge.at) / 1000;
  const moving = Math.abs(d) > 0.02 || gauge.brk > 0.005 || (motionFresh() && gauge.slope < -0.3) || Math.abs(gauge.disp - gauge.shown) > 0.6 || (Math.abs(gauge.slope) > 0.3 && age < 2.2);
  if (moving && !document.hidden) gauge.raf = requestAnimationFrame(gaugeStep);
}
function drawGauge() {
  if (intro.sweep) return; // 開場甩表中：先不要蓋掉
  const kmh = gauge.shown, disp = gauge.disp;
  setText($('#spdNum'), disp == null ? '–' : String(Math.max(0, disp)));
  // 環形錶：0～160 km/h 對應 270°；光條長度＝車速（用小數，光條連續移動）
  const pct = Math.max(0, Math.min(100, ((kmh ?? 0) / 160) * 100));
  const fill = $('#gFill');
  // 間距用 101（避免在弧線尾端多出一個點）；0 km/h 時不畫光條（圓頭線條會留下一個點）
  const dash = `${pct.toFixed(2)} 101`;
  if (fill.style.strokeDasharray !== dash) fill.style.strokeDasharray = dash;
  fill.style.opacity = pct < 0.6 ? '0' : '1';
  if (state.clu) {
    state.clu.setSpeed(kmh, disp == null ? null : Math.max(0, disp));
    state.clu.setBrake(gauge.brk);
    updateGear(disp);
  }
}
// 檔位（由車速推算）：剛連上 P；有車速 D；停住 2 秒 N；再動就 D
function updateGear(disp) {
  const clu = state.clu;
  if (disp == null) return;
  if (state.obdGearAt && performance.now() - state.obdGearAt < 5000) return; // 有 OBD 真檔位就不用車速猜
  if (disp > 0) { clearTimeout(state.gearT); state.gearT = 0; clu.setGear('D'); return; }
  if (clu.gear === 'D' && !state.gearT) state.gearT = setTimeout(() => { state.gearT = 0; if (!gauge.disp) clu.setGear('N'); }, 2000);
}

// 位置只用 transform；大小以整個左側區塊計算（固定不變），不會因為下面元件出現／消失而跳動
function placeBadge() {
  const b = $('#spdBadge'), vm = $('#viewMain'), wrap = $('.cv-wrap');
  if (!b || b.hidden || !vm || vm.hidden) return;
  const W = vm.clientWidth, H = vm.clientHeight;
  if (!W || !H) return;
  // 平面道路：時速錶置中放大，限速縮小放在時速錶右下角；國道：縮到車道畫面右上角，維持「左時速、右限速」雙圓
  const corner = !state.badgeSmall;
  b.classList.toggle('corner', corner);
  const D = Math.max(60, Math.round(corner ? Math.min(H * 0.6, (W - 28) * 0.62, 230) : Math.min(H * 0.55, (W - 28) / 2.12, 190)));
  if (state.badgeD !== D) { state.badgeD = D; b.style.setProperty('--d', `${D}px`); }
  const two = !b.classList.contains('nolim') && !corner;
  const bw = two ? D * 2.12 : D;              // 看得到的寬度（置中模式只算時速圈）
  let x, y, sc;
  if (state.badgeSmall) {
    // 車道動畫右上角（動畫框的位置在國道畫面是固定的）
    const d = Math.max(38, Math.min(60, H * 0.16));
    sc = d / D;
    const right = wrap.offsetLeft + wrap.clientWidth - 8;
    x = right - bw * sc; y = wrap.offsetTop + 8;
  } else {
    sc = 1;
    x = (W - bw) / 2; y = Math.max(6, (H - D) / 2 - Math.min(18, H * 0.05));
  }
  const tf = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${sc.toFixed(4)})`;
  if (b.style.transform !== tf) b.style.transform = tf;
}

// 距離文字：0.95 公里以上用「x.x 公里」，以下用「x00 公尺」（避免出現「1000 公尺」）
function fmtAhead(km) { return km >= 0.95 ? `${km.toFixed(1)} 公里` : `${Math.max(100, Math.round(km * 10) * 100)} 公尺`; }

// ── 監視器彈出：前方 1 公里降速／事件時，找那附近有訊號的監視器，老電視開機顯示 5 秒再關機 ──
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function popCamFor(msg) {
  if (state.camPopBusy || state.hiddenByNative || !$('#camView').hidden) return;
  const cams = camsNear(state.traffic, msg.road, msg.dir, msg.km, 1.0).slice(0, 3);
  if (!cams.length) return;
  state.camPopBusy = true;
  try {
    let snap = null, cam = null;
    for (const c of cams) { snap = await liveSnapshot(c); if (snap) { cam = c; break; } }
    if (!snap) return; // 附近都沒訊號（維修中、黑屏）→ 不彈出
    const pop = $('#camPop');
    $('#camPopImg').src = snap;
    try { await $('#camPopImg').decode(); } catch { /* 解碼失敗就照常顯示 */ }   // 先解碼好，開機動畫第一格不會頓
    setText($('#camPopCap'), `📷 ${cam.name}・即時畫面`);
    pop.hidden = false;
    pop.classList.remove('off');
    await sleep(30); pop.classList.add('on');          // 電視開機：亮點 → 亮線 → 展開畫面
    await sleep(800 + 5000);                            // 畫面停 5 秒
    pop.classList.replace('on', 'off');                 // 電視關機：壓成亮線 → 縮成亮點 → 消失
    await sleep(620);
    pop.hidden = true; pop.classList.remove('off'); $('#camPopImg').removeAttribute('src');
  } finally { state.camPopBusy = false; }
}

// ── 監視器檢視：停車（< 3 km/h 持續 1 秒）播放即時影像；行駛中（> 8 km/h）只顯示靜態畫面 ──
function openCamView(cam) {
  const v = $('#camView'), img = $('#camViewImg'), note = $('#camViewNote');
  setText($('#camViewTitle'), `📷 ${cam.name}`);
  v.hidden = false;
  let mode = '', still = 0, moving = false;
  const tick = async () => {
    const kmh = state.loc?.speed != null ? state.loc.speed * 3.6 : 0;
    if (kmh > 8) { moving = true; still = 0; } else if (kmh < 3 && ++still >= 2) moving = false;
    if (!moving && mode !== 'live') {
      mode = 'live'; setText(note, '');
      img.onerror = () => setText(note, '監視器畫面暫時無法載入（高公局可能維修中）');
      img.src = liveSrc(cam);
    } else if (moving && mode !== 'still') {
      mode = 'still'; img.removeAttribute('src');
      setText(note, '行駛中只顯示靜態畫面，停車後自動播放即時影像');
      const snap = await liveSnapshot(cam);
      if (mode === 'still') { if (snap) img.src = snap; else setText(note, '行駛中只顯示靜態畫面（目前讀不到畫面）'); }
    }
  };
  clearInterval(state.camViewT);
  state.camViewT = setInterval(tick, 1000);
  tick();
  state.closeCamView = () => { clearInterval(state.camViewT); img.onerror = null; img.removeAttribute('src'); v.hidden = true; };
}

// ── 前方 10 公里路況條（iPhone 車載模式右側）──
const STRIP_KM = 10;
function renderStrip() {
  const body = $('#stripBody');
  const m = state.match, adv = state.adv, tr = state.traffic;
  if (!m || !adv || !tr || !Number.isFinite(adv.curKm)) {
    setText($('#stripTitle'), '前方 10 公里');
    setText($('#stripSub'), state.loc ? '尚未行駛在國道／快速公路上' : '定位中…');
    setHtml(body, `<div class="sb-empty">開上國道或快速公路後，這裡會顯示前方 10 公里的<br>車流快慢、🚇 隧道、📷 區間測速、🚨 事故與 ⚠ 降速點</div>`);
    return;
  }
  const road = m.road, dir = m.dir, cur = adv.curKm;
  const ahead = (km) => (dir === 'S' ? km - cur : cur - km);
  const pct = (d) => `${((Math.max(0, Math.min(STRIP_KM, d)) / STRIP_KM) * 100).toFixed(2)}%`;
  setText($('#stripTitle'), `${road.short} ${road.dirLabel?.[dir] || ''}・前方 ${STRIP_KM} 公里`);
  const tt0 = sectionsAhead(road.name, dir, cur, 1)[0];
  setText($('#stripSub'), `目前 ${cur.toFixed(1)}K → ${(dir === 'S' ? cur + STRIP_KM : cur - STRIP_KM).toFixed(1)}K${tt0 ? `・⏱ ${tt0.name} ${tt0.min} 分` : ''}`);
  let html = '<div class="sb-axis">' + [0, 2, 4, 6, 8, 10].map((k) => `<i style="bottom:${pct(k)}">${k ? `${k}` : '0'}</i>`).join('') + '</div>';
  // 車速色帶
  html += '<div class="sb-bar">';
  const pts = road.dirs[dir].filter((p) => Number.isFinite(p.km));
  for (let i = 0; i < pts.length - 1; i++) {
    const a = ahead(pts[i].km), b = ahead(pts[i + 1].km);
    if (b < 0 || a > STRIP_KM || Math.abs(b - a) > 6) continue;
    const lo = Math.max(0, Math.min(a, b)), hi = Math.min(STRIP_KM, Math.max(a, b));
    if (hi <= lo) continue;
    html += `<div class="sb-seg" style="bottom:${pct(lo)};height:${(((hi - lo) / STRIP_KM) * 100).toFixed(2)}%;background:${level(pts[i].avg)?.color || '#475569'}"></div>`;
  }
  html += '</div>';
  // 事件（隧道、區間測速、事故、降速點）
  const evs = [];
  for (const t of config.tunnels) {
    if (t.road !== road.name) continue;
    const en = ahead(dir === 'S' ? t.km[0] : t.km[1]), ex = ahead(dir === 'S' ? t.km[1] : t.km[0]);
    if (ex <= 0 || en > STRIP_KM) continue;
    const d = tr.tunnels?.[t.id]?.[dir];
    const rec = d?.recommend?.laneId != null ? `・建議${laneName(d.recommend.laneId, d.laneCount).replace('車道', '')}` : '';
    html += `<div class="sb-span tunnel" style="bottom:${pct(en)};height:${(((Math.min(STRIP_KM, ex) - Math.max(0, en)) / STRIP_KM) * 100).toFixed(2)}%"></div>`;
    evs.push({ d: Math.max(0, en), cls: 'tunnel', text: `🚇 ${t.name}${t.noLaneChange ? '・禁止變換車道' : ''}${rec}`, inside: en <= 0 });
  }
  for (const z of SPEED_ZONES) {
    if (!zoneApplies(z, road.name, dir)) continue;
    const { entry, exit } = zoneEnds(z, dir);
    const en = ahead(entry), ex = ahead(exit);
    if (ex <= 0 || en > STRIP_KM) continue;
    html += `<div class="sb-span zone" style="bottom:${pct(en)};height:${(((Math.min(STRIP_KM, ex) - Math.max(0, en)) / STRIP_KM) * 100).toFixed(2)}%"></div>`;
    evs.push({ d: Math.max(0, en), cls: 'zone', text: `📷 區間測速・限速 ${z.limit}${en <= 0 ? `・剩 ${ex.toFixed(1)} 公里` : ''}`, inside: en <= 0 });
  }
  for (const e of tr.incidents || []) {
    if (e.road !== road.name || e.group !== dir || !isHazard(e)) continue;
    const d = Math.min(ahead(e.fromKm), ahead(e.toKm ?? e.fromKm));
    if (d < -0.1 || d > STRIP_KM) continue;
    const icon = /施工/.test(e.name + e.type) ? '🚧' : '🚨';
    evs.push({ d: Math.max(0, d), cls: 'incident', text: `${icon} ${e.name || e.type}`, dot: '#ef4444' });
  }
  if (adv.slow && adv.slow.dist <= STRIP_KM) {
    const sm = adv.slow.sum, ls = [...sm.lanes].sort((a, b) => a.avgSpeed - b.avgSpeed);
    const nm = (id) => laneName(id, sm.laneCount).replace('車道', '');
    evs.push({ d: adv.slow.dist, cls: 'slow', text: `⚠ ${nm(ls[0].laneId)}降到 ${ls[0].avgSpeed}・建議${nm(sm.recommend.laneId)}`, dot: '#f59e0b' });
  }
  // 標籤由近到遠排，太擠時往上推，避免重疊
  evs.sort((a, b) => a.d - b.d);
  let lastPos = -100;
  for (const e of evs) {
    const truePos = (e.d / STRIP_KM) * 100;
    const pos = Math.max(truePos, lastPos + 11);
    if (pos > 97) break;
    lastPos = pos;
    if (e.dot) html += `<div class="sb-dot" style="bottom:${truePos.toFixed(2)}%;background:${e.dot}"></div>`;
    html += `<div class="sb-ev ${e.cls}" style="bottom:${pos.toFixed(2)}%"><span class="d">${e.inside ? '目前' : fmtAhead(e.d)}</span><span class="t">${esc(e.text)}</span></div>`;
  }
  html += '<div class="sb-me">▲</div>';
  setHtml(body, html);
}

function nextTunnels(m, maxKm) {
  const km = m.point.km;
  if (!Number.isFinite(km)) return [];
  return config.tunnels
    .filter((t) => t.road === m.road.name)
    .map((t) => {
      const entry = m.dir === 'S' ? t.km[0] : t.km[1];
      return { t, dist: m.dir === 'S' ? entry - km : km - entry, d: state.traffic?.tunnels?.[t.id]?.[m.dir] };
    })
    .filter((x) => x.dist > -0.2 && x.dist <= maxKm)
    .sort((a, b) => a.dist - b.dist);
}

// 路段：沿行車方向列出前方各偵測點（約 20 公里）
// 前方幾個路段（交流道之間）的即時旅行時間：{ name, min, spd }
function sectionsAhead(road, dir, km, n = 4) {
  const secs = (state.traffic?.sections || []).filter((x) => x.road === road && x.dir === dir && (x.tt || x.spd));
  if (!secs.length || !Number.isFinite(km)) return [];
  const S = dir === 'S';
  return secs.filter((x) => (S ? x.to > km + 0.1 : x.from < km - 0.1))
    .sort((a, b) => (S ? a.from - b.from : b.to - a.to))
    .slice(0, n)
    .map((x) => {
      const len = x.to - x.from;
      const sec = x.tt || (x.spd ? (len / x.spd) * 3600 : null);
      return { name: x.name.replace(/[-－~]/, '→'), min: Math.max(1, Math.round(sec / 60)), spd: x.spd || (x.tt ? (len / x.tt) * 3600 : null) };
    });
}

function renderRoadList() {
  const el = $('#viewList');
  const tr = state.traffic;
  const spec = currentSpec();
  let road = null, dir = state.dir, startVd = null;
  if (spec?.kind === 'road') { road = spec.road; dir = spec.dir; startVd = spec.vdId; }
  else if (spec?.kind === 'tunnel') { road = tunnelById(spec.id).road; dir = spec.dir || state.dir; }
  const r = tr?.roads?.[road];
  if (!r) { setHtml(el, '<div class="hint">開上國道／省道，或在地圖上點一個路段後，這裡會列出前方 20 公里每個偵測點的各車道車速。</div>'); return; }
  const pts = r.dirs[dir];
  let i = startVd ? pts.findIndex((p) => p.vdId === startVd) : 0;
  if (spec?.kind === 'tunnel') { const t = tunnelById(spec.id); i = Math.max(0, pts.findIndex((p) => (dir === 'S' ? p.km >= t.km[0] - 2 : p.km <= t.km[1] + 2))); }
  if (i < 0) i = 0;
  const start = pts[i];
  const rows = [];
  for (let k = i; k < pts.length; k++) {
    const p = pts[k];
    if (Number.isFinite(start.km) && Number.isFinite(p.km) && Math.abs(p.km - start.km) > 20) break;
    rows.push(p);
    if (rows.length >= 30) break;
  }
  const tts = sectionsAhead(road, dir, start.km, 4);
  const ttHtml = tts.length ? `<div class="tt-box"><div class="hint">⏱ 前方路段現在要開多久</div>${tts.map((x) => {
    const lv = level(x.spd);
    return `<div class="tt-row" style="--c:${lv?.color || '#64748b'}"><span class="tt-n">${esc(x.name)}</span><b>${x.min} 分</b><small>${x.spd ? `${Math.round(x.spd)} km/h` : ''}</small></div>`;
  }).join('')}</div>` : '';
  const html = ttHtml + `<div class="hint">${esc(r.short)} ${esc(roadDirLabel(r, dir))}・點一列查看該處前方 5 公里</div>` + rows.map((p) => {
    const lv = level(p.avg);
    const bars = [...p.lanes].sort((a, b) => a.laneId - b.laneId).map((l) => `<i style="--c:${level(l.speed)?.color || '#475569'}"></i>`).join('');
    const cam = camsNear(tr, road, dir, p.km, 0.5)[0];
    return `<div class="row-w"><button class="row ${p.vdId === startVd ? 'cur' : ''}" data-vd="${esc(p.vdId)}" style="--c:${lv?.color || '#64748b'}">
      <span class="km">${Number.isFinite(p.km) ? `${p.km.toFixed(1)}K` : '—'}</span>
      <span class="bars">${bars}</span>
      <span class="av">${p.avg ?? '–'}<small>${lv?.label || ''}</small></span></button>${cam ? `<button class="row-cam" data-cam="${esc(cam.id)}">📷</button>` : ''}</div>`;
  }).join('');
  if (!setHtml(el, html)) return;
  el.querySelectorAll('.row').forEach((b) => b.addEventListener('click', () => pick({ kind: 'road', road, dir, vdId: b.dataset.vd })));
  el.querySelectorAll('.row-cam').forEach((b) => b.addEventListener('click', () => { const cam = tr.cctvs.find((c) => c.id === b.dataset.cam); if (cam) openCamView(cam); }));
}

// 隧道：在路上 → 這條路前方的隧道；否則 → 去宜蘭國 5 隧道
function renderTunnelList() {
  const el = $('#viewList');
  const tr = state.traffic;
  const m = state.match;
  let items;
  if (m) {
    items = config.tunnels.filter((t) => t.road === m.road.name).map((t) => {
      const nt = nextTunnels(m, 999).find((x) => x.t.id === t.id);
      return { t, dir: m.dir, dist: nt?.dist ?? null };
    }).sort((a, b) => (a.dist ?? 1e9) - (b.dist ?? 1e9));
  }
  if (!items?.length) {
    const ids = state.dir === 'S' ? config.tripToYilan : [...config.tripToYilan].reverse();
    items = [...ids.map(tunnelById), ...config.tunnels.filter((t) => !config.tripToYilan.includes(t.id))].map((t) => ({ t, dir: state.dir, dist: null }));
  }
  const html = items.map(({ t, dir, dist }) => {
    const d = tr?.tunnels?.[t.id]?.[dir];
    const lv = level(d?.avg);
    const rec = d?.recommend?.laneId != null ? `建議${laneName(d.recommend.laneId, d.laneCount)}` : d?.recommend ? '各車道差不多' : '無資料';
    return `<button class="row" data-id="${t.id}" data-dir="${dir}" style="--c:${lv?.color || '#64748b'}">
      <span class="nm"><b>${esc(t.name)}${t.noLaneChange ? ' ⚠' : ''}</b><span>${esc(t.roadShort)} ${t.dirs?.[dir] || ''}${dist != null ? `・${dist > 0 ? `${dist.toFixed(1)} 公里後` : '目前位置'}` : ''}・${rec}</span></span>
      <span class="av">${d?.avg ?? '–'}<small>${lv?.label || ''}</small></span></button>`;
  }).join('');
  if (!setHtml(el, html)) return;
  el.querySelectorAll('.row').forEach((b) => b.addEventListener('click', () => pick({ kind: 'tunnel', id: b.dataset.id, dir: b.dataset.dir })));
}

// ── 開場：開機動畫散開後「甩表」（0 → 280 → 0，煞車光條一起），地圖從地球飛進目前位置，落地時剛好唸完「GPS已啟動」──
// 原生端第一次拿到車子 GPS 時先問：開場會自己唸「GPS已啟動」就回 true（原生端不再唸，避免唸兩次）
window.__gpsIntro = () => intro.hold || intro.gps;
function startIntro() {
  if (!state.clu && !$('#map')) return;
  intro.hold = true;
  state.gl?.earth(state.loc?.lat, state.loc?.lon);
  setTimeout(sweepGauge, BOOT_MS);              // 動畫散開、主畫面出現的那一刻甩表
  const t0 = performance.now();
  const tryFly = () => {
    if (!intro.hold) return;
    if (state.gl?.loaded && state.loc) { flyIntro(); return; }
    // 沒有向量地圖（改用點陣地圖）或 25 秒都沒定位：放棄開場飛行，照常跟隨
    if (!state.gl && state.map) { intro.hold = false; intro.onLanded?.(); return; }
    if (performance.now() - t0 > 25_000) { intro.hold = false; state.gl?.land(!state.loc); intro.onLanded?.(); if (state.loc) followView(true); return; }
    setTimeout(tryFly, 200);
  };
  setTimeout(tryFly, BOOT_MS + SWEEP_MS + 100);   // 甩表完才開始飛（不跟甩表搶效能）
}
const FLY_MS = 4800;
const SWEEP_MS = 3000;
function flyIntro() {
  const pos = state.disp || state.loc;
  if (state.loc.heading != null && state.loc.speed != null && state.loc.speed * 3.6 > 8) state.bearing = state.loc.heading;
  const pitch = state.view === '3d' ? 50 : 0;
  state.pitch = pitch;
  state.gl.flyIntro({
    lat: pos.lat, lon: pos.lon, zoom: targetZoom() - 1, bearing: state.northUp ? 0 : state.bearing, pitch, f: pitch > 1 ? 0.78 : 0.72, duration: FLY_MS,
    onDone: () => { intro.hold = false; intro.flown = true; state.perfReset = true; renderMap(); if (state.follow) followView(true); setTimeout(() => intro.onLanded?.(), 300); },
  });
  // 提示音＋「GPS已啟動」約 1.7 秒：讓它剛好在落地時唸完
  setTimeout(() => { intro.gps = true; if (N?.chimeSay) N.chimeSay('GPS已啟動'); else speak('GPS已啟動'); }, FLY_MS - 1700);
  setTimeout(() => { if (intro.hold) { intro.hold = false; intro.flown = true; state.gl?.land(); intro.onLanded?.(); } }, FLY_MS + 1500); // 保險
}
function sweepGauge() {
  const clu = state.clu;
  if (!clu) return;
  intro.sweep = true;
  // 上去、下來各 1.5 秒；速度接近等速（頭尾稍微緩一點）→ 數字每格前進的量差不多，看起來是連續滾動不是跳
  const UP = 1500, DOWN = 1500, t0 = performance.now();
  const ease = (x) => 0.75 * x + 0.25 * (0.5 - Math.cos(Math.PI * x) / 2);
  const step = (t) => {
    const e = t - t0;
    const f = e < UP ? ease(e / UP) : e < UP + DOWN ? 1 - ease((e - UP) / DOWN) : 0;
    const v = 280 * Math.max(0, f);
    clu.setSpeed(v, Math.round(v));
    clu.setBrake(f);
    setText($('#spdNum'), String(Math.round(v)));
    const fill = $('#gFill');
    if (fill) { const pct = Math.min(100, (v / 160) * 100); fill.style.strokeDasharray = `${pct.toFixed(2)} 101`; fill.style.opacity = pct < 0.6 ? '0' : '1'; }
    if (e < UP + DOWN) requestAnimationFrame(step);
    else { intro.sweep = false; drawGauge(); if (intro.panelPending) { intro.panelPending = false; renderPanel(); } }
  };
  requestAnimationFrame(step);
}

// Android Auto 車機畫面：連上時播一次載入動畫（手機車載模式、背景語音不播）
// 開機音由手機原生端播：聲音真正開始響時呼叫 window.__bootGo → 動畫同一刻開始（不會畫面先跑、聲音慢半拍）
// 開機音等動畫第一格真的畫到車機上才播（車機畫面還沒出來時不會先響）
const BOOT = N && MODE === 'car' && !EMBED && !params.has('noboot') && playBootAnim({
  waitSound: !!N.playBootSound,
  onFirstFrame: () => { try { N.playBootSound?.(); } catch { window.__bootGo?.(); } },
  onStart: () => { setTimeout(() => speak('車載模式已啟動'), BOOT_MS + 900); startIntro(); },
});
if (BOOT) { window.__bootGo = () => BOOT.go(); intro.hold = true; } // 開機動畫期間地圖就先停在地球、GPS 語音交給開場
// 動畫播放時，地圖與路況晚 2 秒才開始載入（粒子飛進來那段不跟動畫搶效能 → 開頭不卡）
const BOOT_DEFER = BOOT ? 2000 : 0;
init();
