import { getPlaces, setPlace } from './nav.js';
import 'leaflet/dist/leaflet.css';
import './style.css';
import L from 'leaflet';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { TextToSpeech } from '@capacitor-community/text-to-speech';
import { TunnelRenderer } from './tunnel-renderer.js';
import { config, getTraffic } from './data/index.js';
import { summarize, dirGroup } from './data/freeway.js';
import { getTdxSettings, saveTdxSettings, testTdx } from './data/tdx.js';
import { LocalNotifications } from '@capacitor/local-notifications';
import { matchRoad, aheadAdvice, Notifier, looksDriving, RoadLock, GpsFilter, LevelTracker } from './driving.js';
import { getIncidents } from './data/incidents.js';
import { keepAwake, releaseAwake } from './carweb.js';
const gpsFilter = new GpsFilter();
const roadLock = new RoadLock();
const levels = new LevelTracker();

const BackgroundGeolocation = registerPlugin('BackgroundGeolocation');
const LaneAuto = registerPlugin('LaneAuto');
const DRIVE_KEY = 'drive-settings';
const getDrive = () => { try { return { autoLocate: true, notify: true, background: true, voice: false, ...JSON.parse(localStorage.getItem(DRIVE_KEY) || '{}') }; } catch { return { autoLocate: true, notify: true, background: true, voice: false }; } };
const saveDrive = (d) => localStorage.setItem(DRIVE_KEY, JSON.stringify(d));
const notifier = new Notifier();

const FORCE_DEMO = new URLSearchParams(location.search).has('demo');
const REFRESH_MS = 60_000;
const $ = (s) => document.querySelector(s);
const state = {
  pos: null, posMarker: null, watcherId: null, webWatch: false, firstFix: true, follow: false, match: null, matchHist: null,
  lastRefresh: 0, refreshing: false,
  traffic: null, dir: 'S', map: null, roadLayer: null, tunnelLayer: null, camLayer: null, renderer: null,
  openSpec: null, sectionRenderer: null, openCam: null, camRenderer: null, camSnapTimer: null,
};

import { openNavSearch, requestNav } from './navsearch.js';
import { playBootAnim } from './bootanim.js';
import { getTrips, tripStats, clearTrips } from './trips.js';
import { AHEAD_KM, level, laneName, esc, tunnelById, roadDirLabel, fmtKm, roadNum, tunnelDirLabel as tdl, getSection as sharedSection, mixWithMusic } from './shared.js';
const tunnelDirLabel = (t, dir = state.dir) => tdl(t, dir);
const getSection = (spec) => sharedSection(state.traffic, spec, state.dir);

// ── 初始化 ─────────────────────────────────────────
async function init() {
  const syncTop = () => document.documentElement.style.setProperty('--top', `${document.querySelector('.topbar').offsetHeight}px`);
  syncTop(); new ResizeObserver(syncTop).observe(document.querySelector('.topbar'));
  initMap();
  renderLegend();
  document.querySelectorAll('.dir-toggle button').forEach((b) =>
    b.addEventListener('click', () => {
      state.dir = b.dataset.dir;
      document.querySelectorAll('.dir-toggle button').forEach((x) => x.classList.toggle('active', x === b));
      renderAll();
      if (state.openSpec?.kind === 'tunnel') { state.openSpec.dir = state.dir; updateSectionModal(true); }
    }),
  );
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => closeModal(b.closest('.modal'))));
  document.querySelectorAll('.modal').forEach((m) => m.addEventListener('click', (e) => { if (e.target === m) closeModal(m); }));
  // 底部清單：收合時點任何地方都展開；把手點一下切換；往上滑展開、（捲到頂時）往下滑收合
  const sheet = $('#sheet');
  const setSheet = (collapsed) => {
    sheet.classList.toggle('collapsed', collapsed);
    sheet.scrollTop = 0;
    $('#sheetHint').textContent = collapsed ? '▲ 展開清單' : '▼ 收合';
  };
  $('#sheetHandle').addEventListener('click', (e) => { e.stopPropagation(); setSheet(!sheet.classList.contains('collapsed')); });
  sheet.addEventListener('click', (e) => {
    if (!sheet.classList.contains('collapsed')) return;
    e.preventDefault(); e.stopPropagation(); setSheet(false);   // 收合時點到裡面的按鈕也只是展開，不會誤觸
  }, true);
  let y0 = null;
  sheet.addEventListener('touchstart', (e) => { y0 = e.touches[0].clientY; }, { passive: true });
  sheet.addEventListener('touchend', (e) => {
    if (y0 == null) return;
    const dy = e.changedTouches[0].clientY - y0; y0 = null;
    if (sheet.classList.contains('collapsed') && dy < -25) setSheet(false);
    else if (!sheet.classList.contains('collapsed') && sheet.scrollTop <= 0 && dy > 45) setSheet(true);
  }, { passive: true });
  window.__setSheet = setSheet;
  $('#speakBtn').addEventListener('click', speak);
  $('#locateBtn').addEventListener('click', locateMe);
  initSettings();
  initNotifications();
  $('#driveBanner').addEventListener('click', () => { const m = state.match?.m; if (m) openSection({ kind: 'road', road: m.road.name, dir: m.dir, vdId: m.point.vdId }); });
  state.map.on('dragstart', () => { state.follow = false; });
  $('#cmOpenSection').addEventListener('click', () => {
    const spec = state.openCam?.spec;
    closeModal($('#camModal'));
    if (spec) openSection(spec);
  });
  await refresh();
  // 背景暫停：App 切到背景 / 螢幕關閉時不更新（省 TDX 用量與流量、電量），回到前景立刻補抓
  startTracking();
  setInterval(() => { if (!document.hidden) refresh(); }, REFRESH_MS);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - state.lastRefresh > REFRESH_MS - 5000) refresh();
  });
}

async function refresh() {
  if (state.refreshing) return;
  state.refreshing = true;
  try { await doRefresh(); } finally { state.refreshing = false; state.lastRefresh = Date.now(); }
}

async function doRefresh() {
  try {
    state.traffic = await getTraffic({ forceDemo: FORCE_DEMO });
  } catch (e) {
    $('#updated').textContent = '連線失敗，稍後重試';
    return;
  }
  const b = $('#modeBadge');
  b.className = `badge ${state.traffic.mode}`;
  b.textContent = state.traffic.mode === 'live' ? `即時・${state.traffic.sources.join('＋')}` : (state.traffic.sources.length ? `示範＋${state.traffic.sources.join('＋')}` : '示範資料');
  b.title = state.traffic.reason || '';
  const t = new Date(state.traffic.updatedAt);
  $('#updated').textContent = `更新 ${t.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' })}・每分鐘自動更新${state.traffic.tdxError ? '・⚠ 省道連線失敗' : ''}`;
  renderAll();
  evaluateDriving();
  if (state.openSpec) updateSectionModal(false);
  if (state.openCam) updateCamLanes();
}

function renderAll() {
  renderRoads();
  renderTunnels();
  renderCams();
  renderTrip();
  renderRoadChips();
}

// ── 地圖 ───────────────────────────────────────────
function initMap() {
  // 所有線條共用同一個 canvas，避免多層 canvas 互相攔截點擊
  const renderer = L.canvas({ padding: 0.3, tolerance: 8 });
  const map = L.map('map', { zoomControl: false, attributionControl: true, renderer });
  L.control.zoom({ position: 'bottomright' }).addTo(map);
  // 國土測繪中心「臺灣通用電子地圖」（免金鑰）；載入失敗時改用 OpenStreetMap
  const nlsc = L.tileLayer('https://wmts.nlsc.gov.tw/wmts/EMAP/default/GoogleMapsCompatible/{z}/{y}/{x}', {
    maxZoom: 19, attribution: '© 內政部國土測繪中心',
  }).addTo(map);
  let tileErrors = 0;
  nlsc.on('tileerror', () => {
    if (++tileErrors !== 6) return;
    map.removeLayer(nlsc);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
  });
  state.map = map; window.__map = map;
  state.renderer = renderer;
  // 診斷：網址加 ?debug 時，在畫面上顯示地圖狀態與錯誤（用來找 iPhone Safari 上的問題）
  if (new URLSearchParams(location.search).has('debug')) initDebug(map, nlsc);
  state.roadLayer = L.layerGroup().addTo(map);
  state.tunnelLayer = L.layerGroup().addTo(map);
  state.camLayer = L.layerGroup().addTo(map);
  map.on('zoomend', () => { if (state.traffic) { renderRoads(); renderTunnels(); renderCams(); } });
  map.on('moveend', () => state.traffic && renderCams());
  // 一開始顯示全台
  map.fitBounds([[21.9, 120.05], [25.3, 121.95]], { paddingTopLeft: [0, 70], paddingBottomRight: [0, window.innerWidth < 900 ? 200 : 0] });
}

function initDebug(map, base) {
  const box = document.createElement('pre');
  box.style.cssText = 'position:fixed;z-index:99999;left:6px;right:6px;top:120px;max-height:45vh;overflow:auto;margin:0;padding:8px;background:#000d;color:#a7f3d0;font:12px/1.45 ui-monospace,monospace;border-radius:8px;white-space:pre-wrap;pointer-events:none';
  document.body.append(box);
  const st = { tileOk: 0, tileErr: 0, lastTileErr: '', errors: [] };
  const hook = (layer) => {
    layer.on('tileload', () => st.tileOk++);
    layer.on('tileerror', (e) => { st.tileErr++; st.lastTileErr = e?.tile?.src || ''; });
  };
  hook(base);
  map.on('layeradd', (e) => { if (e.layer instanceof L.TileLayer && e.layer !== base) hook(e.layer); });
  window.addEventListener('error', (e) => st.errors.push(`${e.message} @${(e.filename || '').split('/').pop()}:${e.lineno}`));
  window.addEventListener('unhandledrejection', (e) => st.errors.push(`Promise: ${e.reason?.message || e.reason}`));
  setInterval(() => {
    const c = map.getCenter(), sz = map.getSize();
    let lines = 0; state.roadLayer?.eachLayer(() => lines++);
    const tr = state.traffic;
    box.textContent = [
      `UA: ${navigator.userAgent.slice(0, 90)}`,
      `地圖尺寸 ${sz.x}×${sz.y}　縮放 ${map.getZoom().toFixed(1)}　中心 ${c.lat.toFixed(3)},${c.lng.toFixed(3)}`,
      `圖磚 成功 ${st.tileOk}　失敗 ${st.tileErr}`,
      st.lastTileErr ? `最後失敗圖磚 ${st.lastTileErr.slice(0, 90)}` : '',
      `路況 ${tr ? `${tr.mode}・${Object.keys(tr.roads || {}).length} 條路・${(tr.cctvs || []).length} 監視器` : '未載入'}　畫出路段 ${lines}`,
      `定位 ${state.pos ? `${state.pos.lat.toFixed(4)},${state.pos.lon.toFixed(4)}` : '無'}`,
      st.errors.length ? `錯誤：\n${st.errors.slice(-6).join('\n')}` : '錯誤：無',
    ].filter(Boolean).join('\n');
  }, 1000);
}

function renderRoads() {
  const g = state.roadLayer;
  g.clearLayers();
  const z = state.map.getZoom();
  const weight = z >= 13 ? 7 : z >= 11 ? 5 : 3.5;
  for (const r of Object.values(state.traffic?.roads || {})) {
    const pts = r.dirs[state.dir];
    const hw = r.kind === 'highway';
    const linked = new Set();
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      if (!Number.isFinite(a.lat) || !Number.isFinite(b.lat) || !Number.isFinite(a.km) || !Number.isFinite(b.km) || Math.abs(a.km - b.km) > (hw ? 6 : 4)) continue;
      linked.add(a); linked.add(b);
      const lv = level(a.avg);
      L.polyline([[a.lat, a.lon], [b.lat, b.lon]], { renderer: state.renderer, color: lv?.color || '#64748b', weight: hw ? weight * 0.8 : weight, opacity: 0.95, lineCap: 'round' })
        .addTo(g)
        .on('click', () => openSection({ kind: 'road', road: r.name, dir: state.dir, vdId: a.vdId }));
    }
    // 連不成線的偵測點（省道常見）畫圓點
    if (z < 9) continue;
    for (const p of pts) {
      if (linked.has(p) || !Number.isFinite(p.lat)) continue;
      L.circleMarker([p.lat, p.lon], { renderer: state.renderer, radius: z >= 13 ? 7 : 5, color: '#0b1220', weight: 1.5, fillColor: level(p.avg)?.color || '#64748b', fillOpacity: 1 })
        .addTo(g)
        .on('click', () => openSection({ kind: 'road', road: r.name, dir: state.dir, vdId: p.vdId }));
    }
  }
}

function renderTunnels() {
  const g = state.tunnelLayer;
  g.clearLayers();
  const z = state.map.getZoom();
  if (z < 10) return; // 全台視角不顯示隧道標記，避免太擠
  for (const t of config.tunnels) {
    const d = state.traffic?.tunnels?.[t.id]?.[state.dir];
    const a = d?.avg ?? null;
    const lv = level(a);
    const color = lv?.color || '#64748b';
    L.polyline(t.coords, { color: '#000', weight: 12, opacity: 0.5 }).addTo(g);
    const line = L.polyline(t.coords, { color, weight: 8, opacity: 0.95, dashArray: '2 10' }).addTo(g);
    line.on('click', () => openSection({ kind: 'tunnel', id: t.id }));
    const tip = `${t.name} ${a != null ? `${a} km/h・${lv.label}` : ''}`;
    if (z >= 13) {
      line.bindTooltip(tip, { permanent: true, direction: 'top', className: 'tunnel-label', offset: [0, -6] });
    } else {
      const mid = t.coords[Math.floor((t.coords.length - 1) / 2)];
      const icon = L.divIcon({ className: '', html: `<div class="t-dot" style="--c:${color}"><b>${a ?? '–'}</b><span>${t.name.replace('隧道', '')}</span></div>`, iconSize: [0, 0] });
      L.marker(mid, { icon, title: tip }).addTo(g).on('click', () => openSection({ kind: 'tunnel', id: t.id }));
    }
  }
}

function renderCams() {
  const g = state.camLayer;
  g.clearLayers();
  if (state.map.getZoom() < 13) return; // 放大後才顯示監視器
  const bounds = state.map.getBounds().pad(0.2);
  for (const cam of state.traffic?.cctvs || []) {
    if (!Number.isFinite(cam.lat) || !Number.isFinite(cam.lon) || !bounds.contains([cam.lat, cam.lon])) continue;
    const icon = L.divIcon({ className: '', html: `<div class="cam-marker ${cam.simulated ? 'sim' : ''}">📷</div>`, iconSize: [26, 26], iconAnchor: [13, 13] });
    L.marker([cam.lat, cam.lon], { icon, title: cam.name }).addTo(g).on('click', () => openCam(cam));
  }
}

function renderLegend() {
  const range = ['≥ 60', '40–60', '20–40', '< 20'];
  $('#legend').innerHTML = config.levels.map((l, i) => `<div><i style="background:${l.color}"></i>${l.label} <span style="color:#94a3b8">${range[i]}</span></div>`).join('');
}

// ── 行車模式：定位、比對道路、推播建議車道 ─────────────
async function startTracking({ fine = !!document.getElementById('carFrame') } = {}) {
  await stopTracking();
  const d = getDrive();
  if (!d.autoLocate && !fine) { renderDriveBanner(); return; }
  if (Capacitor.isNativePlatform()) {
    try {
      if (d.notify) await LocalNotifications.requestPermissions();
      // 車載模式：每 5 公尺更新（畫面要跟得上）；平常 60 公尺（省電）
      const opts = { requestPermissions: true, stale: false, distanceFilter: fine ? 5 : 60 };
      if (d.background && (d.notify || d.voice)) {
        // Android 規定背景定位需顯示常駐通知
        opts.backgroundTitle = '行車車道偵測中';
        opts.backgroundMessage = '在國道上偵測前方車流，壅塞時推播建議車道';
      }
      state.watcherId = await BackgroundGeolocation.addWatcher(opts, (loc, err) => {
        if (err) {
          if (err.code === 'NOT_AUTHORIZED') renderDriveBanner('未取得定位權限，請到手機設定允許「位置」');
          return;
        }
        onLocation({ lat: loc.latitude, lon: loc.longitude, speed: loc.speed, heading: loc.bearing, acc: loc.accuracy });
      });
    } catch (e) { console.warn('定位啟動失敗', e); }
  } else if (navigator.geolocation) {
    state.webWatch = true;
    state.watcherId = navigator.geolocation.watchPosition(
      (p) => onLocation({ lat: p.coords.latitude, lon: p.coords.longitude, speed: p.coords.speed, heading: p.coords.heading, acc: p.coords.accuracy }),
      (e) => console.warn('定位失敗', e),
      { enableHighAccuracy: true, maximumAge: 10000 },
    );
  }
}

async function stopTracking() {
  if (state.watcherId == null) return;
  try {
    if (state.webWatch) navigator.geolocation.clearWatch(state.watcherId);
    else await BackgroundGeolocation.removeWatcher({ id: state.watcherId });
  } catch { /* ignore */ }
  state.watcherId = null; state.webWatch = false;
}

// ── 停車自動關閉：App 在背景、10 分鐘沒移動 → 停止背景定位；Android 直接把 App 從背景關掉 ──
const IDLE_MS = 10 * 60e3;
const idle = { lastMoveAt: Date.now(), anchor: null, hiddenAt: document.hidden ? Date.now() : 0, stopped: false };
function noteMovement(loc) {
  const moved = (loc.speed != null && loc.speed > 2) || (idle.anchor && distM(idle.anchor, loc) > 150);
  if (!idle.anchor || moved) { idle.anchor = { lat: loc.lat, lon: loc.lon }; if (moved) idle.lastMoveAt = Date.now(); }
}
function distM(a, b) {
  const r = Math.PI / 180, x = (b.lon - a.lon) * r * Math.cos(((a.lat + b.lat) / 2) * r), y = (b.lat - a.lat) * r;
  return Math.hypot(x, y) * 6371000;
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { idle.hiddenAt = Date.now(); return; }
  idle.hiddenAt = 0;
  // iPhone 等不能自動關 App 的平台：回到前景時恢復定位
  if (idle.stopped) { idle.stopped = false; idle.lastMoveAt = Date.now(); if (getDrive().autoLocate) startTracking(); }
});
setInterval(async () => {
  if (!document.hidden || idle.stopped || !idle.hiddenAt) return;
  // 從「切到背景」或「最後一次移動」較晚的那個時間開始算
  if (Date.now() - Math.max(idle.lastMoveAt, idle.hiddenAt) < IDLE_MS) return;
  idle.stopped = true;
  console.info('停車超過 10 分鐘且在背景：停止背景定位');
  await stopTracking();
  if (isAndroidApp()) { try { await LaneAuto.exit(); } catch { /* ignore */ } }
}, 30e3);

function onLocation(loc) {
  if (!Number.isFinite(loc.lat) || !Number.isFinite(loc.lon)) return;
  // Android 車載模式：把手機定位直接交給車載畫面（不另外開一個 GPS）
  if (window.__feedsLoc) { try { document.getElementById('carFrame')?.contentWindow?.__nativeLoc?.(loc.lat, loc.lon, loc.speed, loc.heading, loc.acc); } catch { /* ignore */ } }
  noteMovement(loc);
  if (loc.heading != null && loc.heading < 0) loc.heading = null;
  if (loc.speed != null && loc.speed < 0) loc.speed = null;
  loc.t = Date.now();
  // 精準度差（地下室）/ 亂跳 / 停車飄移 → 不採用，地圖不亂跳
  if (!gpsFilter.push(loc)) return;
  state.pos = loc;
  const ll = [loc.lat, loc.lon];
  if (!state.posMarker) {
    state.posMarker = L.circleMarker(ll, { radius: 8, color: '#fff', weight: 3, fillColor: '#3b82f6', fillOpacity: 1, interactive: false }).addTo(state.map);
  } else state.posMarker.setLatLng(ll);
  if (state.firstFix) { state.firstFix = false; state.map.setView(ll, 12); }
  else if (state.follow) state.map.panTo(ll, { animate: false });
  // 行車中（在路上）即使 App 在背景也持續更新路況
  if (Date.now() - state.lastRefresh > REFRESH_MS && !state.refreshing && (!document.hidden || state.match)) refresh();
  evaluateDriving();
}

function evaluateDriving() {
  const loc = state.pos;
  if (!loc || !state.traffic) return;
  // 高架／平面重疊路段（國 1 與五楊高架等）：判斷在哪一層
  const res = levels.resolve(state.traffic.roads, loc, state.matchHist, matchRoad(state.traffic.roads, loc, state.matchHist));
  const raw = res.m;
  if (res.info && raw && roadLock.road && roadLock.road !== raw.road.name && [res.info.pair.ground, res.info.pair.elevated].includes(roadLock.road)) roadLock.force(raw.road.name);
  state.matchHist = raw ? { road: raw.road.name, km: raw.point.km } : null;
  const m = roadLock.update(raw, loc);
  if (!m) { state.match = null; renderDriveBanner(); return; }
  const adv = aheadAdvice(state.traffic, config.tunnels, m, state.pos);
  state.match = looksDriving(loc, adv) ? { m, adv } : null;
  renderDriveBanner();
  if (!state.match || !m.dirKnown) return;
  const d = getDrive();
  if (!d.notify && !d.voice) return;
  if (state.traffic.mode === 'demo' && !FORCE_DEMO) return; // 示範資料不推播
  // 車機畫面或 Android Auto 背景引擎正在播報 → 手機這邊不重複
  if (Date.now() - Number(localStorage.getItem('engine-alive') || 0) < 30_000) return;
  const msg = notifier.decide(m, adv, level);
  if (!msg) return;
  if (d.notify) pushNotify(msg, { kind: 'road', road: m.road.name, dir: m.dir, vdId: m.point.vdId });
  if (d.voice) sayText(msg.speech || msg.title);
}

function renderDriveBanner(text) {
  const el = $('#driveBanner');
  if (text) { el.hidden = false; el.className = 'drive-banner warn'; el.textContent = text; return; }
  const cur = state.match;
  if (!cur) { el.hidden = true; return; }
  const { m, adv } = cur;
  const dirLabel = m.road.dirLabel?.[m.dir] || '';
  const km = Number.isFinite(m.point.km) ? `${m.point.km.toFixed(1)}K` : '';
  const lv = level(adv.sum.avg);
  const rec = adv.tunnel?.d?.recommend?.laneId != null
    ? `${adv.tunnel.t.name}前請走${laneName(adv.tunnel.d.recommend.laneId, adv.tunnel.d.laneCount)}`
    : adv.sum.recommend?.laneId != null ? `建議${laneName(adv.sum.recommend.laneId, adv.sum.laneCount)}` : '各車道差不多';
  el.hidden = false;
  el.className = 'drive-banner';
  el.style.setProperty('--c', lv?.color || '#64748b');
  el.innerHTML = m.dirKnown
    ? `<b>🚗 ${esc(m.road.short)} ${dirLabel} ${km}</b><span>前方 ${lv?.label || ''} ${adv.sum.avg ?? '–'} km/h・<strong>${esc(rec)}</strong> ›</span>`
    : `<b>🚗 ${esc(m.road.short)} ${km}</b><span>判斷行車方向中…</span>`;
}

async function initNotifications() {
  if (Capacitor.isNativePlatform()) {
    try {
      await LocalNotifications.createChannel({ id: 'lane', name: '車道建議', description: '前方壅塞時的建議車道', importance: 5, vibration: true, visibility: 1 });
      await LocalNotifications.addListener('localNotificationActionPerformed', (e) => {
        const spec = e.notification?.extra;
        if (spec?.road) openSection(spec);
      });
    } catch (e) { console.warn(e); }
  }
}

async function pushNotify({ title, body }, spec) {
  try {
    if (Capacitor.isNativePlatform()) {
      await LocalNotifications.schedule({ notifications: [{ id: Math.floor(Date.now() / 1000) % 2147483647, title, body, channelId: 'lane', extra: spec }] });
    } else if ('Notification' in window) {
      if (Notification.permission === 'default') await Notification.requestPermission();
      if (Notification.permission === 'granted') new Notification(title, { body, tag: 'lane' });
    }
  } catch (e) { console.warn('推播失敗', e); }
}

// 我的位置：移到目前位置並跟隨；在路上時開啟前方路段
function locateMe() {
  if (state.pos) {
    state.follow = true;
    state.map.setView([state.pos.lat, state.pos.lon], 14);
    const m = state.match?.m;
    if (m) openSection({ kind: 'road', road: m.road.name, dir: m.dir, vdId: m.point.vdId });
    return;
  }
  if (!getDrive().autoLocate) { saveDrive({ ...getDrive(), autoLocate: true }); }
  state.firstFix = true;
  startTracking();
}

// ── 底部面板 ───────────────────────────────────────
function tripItemHtml(t) {
  const d = state.traffic?.tunnels?.[t.id]?.[state.dir];
  const lanes = d?.lanes || [];
  const lv = level(d?.avg);
  const rec = d?.recommend;
  const n = d?.laneCount || t.lanes;
  const recText = !rec ? '無資料' : rec.laneId == null ? '各車道差不多' : `建議 ${laneName(rec.laneId, n)}`;
  return `<button class="trip-item" data-id="${t.id}" style="--lv:${lv?.color || '#475569'}">
    <div class="name">${esc(t.name)}<small>${t.roadShort} ${t.km[0]}K–${t.km[1]}K・${tunnelDirLabel(t)}</small></div>
    <div class="rec ${rec?.laneId == null ? 'same' : ''}">${recText}</div>
    <div class="mini-road ${t.noLaneChange ? 'solid' : ''}">
      ${lanes.map((l) => `<div class="mini-lane ${rec?.laneId === l.laneId ? 'best' : ''}" style="background:${level(l.avgSpeed)?.color}">${l.avgSpeed}</div>`).join('') || '<div class="mini-lane" style="background:#475569;color:#cbd5e1">尚無車道資料</div>'}
    </div>
  </button>`;
}

function renderTrip() {
  const trip = config.tripToYilan.map(tunnelById);
  const ordered = state.dir === 'S' ? trip : [...trip].reverse();
  $('#tripTitle').textContent = state.dir === 'S' ? '🚗 去宜蘭：國5 隧道車道建議' : '🚗 回台北：國5 隧道車道建議';
  $('#tripList').innerHTML = ordered.map(tripItemHtml).join('');
  const others = config.tunnels.filter((t) => !config.tripToYilan.includes(t.id));
  $('#otherList').innerHTML = others.map(tripItemHtml).join('');
  document.querySelectorAll('.trip-item').forEach((el) => el.addEventListener('click', () => openSection({ kind: 'tunnel', id: el.dataset.id })));
}

// 全台國道：每條道路一個按鈕，顯示壅塞處數，點擊後地圖移到該道路
function renderRoadChips() {
  const all = Object.values(state.traffic?.roads || {}).sort((a, b) => roadNum(a.name) - roadNum(b.name) || a.name.localeCompare(b.name));
  const chip = (r) => {
    const pts = r.dirs[state.dir];
    const bad = pts.filter((p) => p.avg != null && p.avg < 40).length;
    const slow = pts.filter((p) => p.avg != null && p.avg >= 40 && p.avg < 60).length;
    const c = bad ? level(30).color : slow ? level(50).color : level(80).color;
    const note = !pts.length ? '此方向無資料' : bad ? `${bad} 處壅塞` : slow ? `${slow} 處慢速` : '順暢';
    return `<button class="road-chip" data-road="${esc(r.name)}" style="--c:${c}"><b>${esc(r.short)}</b><span>${roadDirLabel(r, state.dir)}・${note}</span></button>`;
  };
  const fw = all.filter((r) => r.kind !== 'highway'), hw = all.filter((r) => r.kind === 'highway');
  const tdx = getTdxSettings();
  $('#roadChips').innerHTML = fw.map(chip).join('') || '<div class="sub">載入中…</div>';
  $('#hwChips').innerHTML = hw.length ? hw.map(chip).join('')
    : `<div class="sub">${tdx.enabled ? (state.traffic?.tdxError ? `⚠ ${esc(state.traffic.tdxError)}` : '載入中…') : '尚未設定 TDX 金鑰。'} <button class="link-btn" data-open-settings>⚙ 設定</button></div>`;
  $('#hwChips').querySelector('[data-open-settings]')?.addEventListener('click', openSettings);
  document.querySelectorAll('.road-chip').forEach((el) => el.addEventListener('click', () => {
    const r = state.traffic.roads[el.dataset.road];
    const ll = [...r.dirs.S, ...r.dirs.N].filter((p) => Number.isFinite(p.lat)).map((p) => [p.lat, p.lon]);
    if (ll.length) state.map.fitBounds(L.latLngBounds(ll).pad(0.05), { paddingTopLeft: [0, 70], paddingBottomRight: [0, 60], maxZoom: 14 });
    if (window.innerWidth < 900) window.__setSheet(true);
  }));
}

// ── 設定：TDX 金鑰（只存在本機）────────────────────
// ── Android Auto（僅 Android App）──────────────────
const isAndroidApp = () => Capacitor.getPlatform() === 'android';
async function renderAutoStatus() {
  if (!isAndroidApp()) return;
  let st;
  try { st = await LaneAuto.getStatus(); } catch { return; }
  $('#aaSection').hidden = false;
  $('#aaAuto').checked = !!st.autoStart;
  if ($('#aaHome')) $('#aaHome').checked = st.stayHome !== false;
  const items = [
    ['location', st.location, '定位權限'],
    ['bgLocation', st.bgLocation, '定位「一律允許」（背景自動啟動需要）'],
    ['bluetooth', st.bluetooth, '附近裝置／藍牙（偵測接上車子）'],
    ['notify', st.notify, '通知權限'],
    ['battery', st.battery, '電池「不受限制」（避免被系統關掉）'],
    ...(st.carSpeed === undefined ? [] : [['carSpeed', st.carSpeed, '車輛資訊（讀取車速；隧道裡也準）']]),
  ];
  $('#aaList').innerHTML = items.map(([k, ok, label]) =>
    `<div class="aa-item ${ok ? 'ok' : ''}"><span>${ok ? '✅' : '⚠️'} ${label}</span>${ok ? '' : `<button data-perm="${k}">${k === 'bgLocation' || k === 'battery' ? '去設定' : '允許'}</button>`}</div>`).join('');
  try {
    const yt = await LaneAuto.youtubeStatus();
    $('#ytRow').classList.toggle('ok', !!yt.loggedIn);
    $('#ytLogin').textContent = yt.loggedIn ? '帳號' : '登入';
    $('#ytRow span').textContent = `🎵 車機 YouTube${yt.loggedIn ? '（已登入）' : ''}：車機「前方」連點 5 下開啟`;
  } catch { /* 舊版原生端 */ }
  $('#aaList').querySelectorAll('[data-perm]').forEach((b) => b.addEventListener('click', async () => {
    await LaneAuto.request({ name: b.dataset.perm });
    setTimeout(renderAutoStatus, 1500);
  }));
}

function initAuto() {
  if (!isAndroidApp()) return;
  $('#aaAuto').addEventListener('change', async (e) => {
    await LaneAuto.setAutoStart({ enabled: e.target.checked });
    renderAutoStatus();
  });
  $('#aaHome')?.addEventListener('change', async (e) => { await LaneAuto.setStayHome({ enabled: e.target.checked }); });
  $('#ytLogin').addEventListener('click', () => LaneAuto.youtubeLogin());
  $('#aaTest').addEventListener('click', async () => {
    try { await LaneAuto.test(); $('#aaTest').textContent = '✅ 已在背景啟動，前方壅塞時會語音播報（10 分鐘）'; }
    catch (e) { $('#aaTest').textContent = `❌ ${e.message || e}（請先允許定位）`; }
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('#settingsModal').hidden) renderAutoStatus(); });
}

// 事件原始資料：列出高公局即時事件與阻斷車道原始代碼（給使用者對照 1968 App，確認每一碼代表的車道）
function initIncidents() {
  let lines = [];
  $('#incLoad').addEventListener('click', async () => {
    $('#incStatus').textContent = '載入中…';
    const r = await getIncidents({ force: true });
    const list = [...r.list].filter((e) => !e.ended).sort((a, b) => (/1/.test(b.blockage) - /1/.test(a.blockage)) || a.road.localeCompare(b.road, 'zh-Hant') || a.fromKm - b.fromKm);
    const withLane = list.filter((e) => /1/.test(e.blockage)).length;
    $('#incStatus').textContent = r.error && !list.length ? `❌ 讀取失敗：${r.error}` : `✅ 共 ${list.length} 筆事件，其中 ${withLane} 筆有阻斷車道代碼（${new Date().toLocaleTimeString('zh-TW', { hour12: false })}）`;
    const short = (road) => road.replace('國道', '國').replace('號', '');
    const km = (e) => (e.toKm != null && Math.abs(e.toKm - e.fromKm) > 0.05 ? `${e.fromKm.toFixed(1)}→${e.toKm.toFixed(1)}K` : `${e.fromKm.toFixed(1)}K`);
    lines = list.map((e) => `${short(e.road)} ${e.dirLabel} ${km(e)}｜${e.name || e.type}｜阻斷代碼 ${e.blockageRaw || '（空）'}${e.location ? `｜${e.location}` : ''}｜${e.time}｜ID ${e.id}`);
    $('#incList').innerHTML = list.slice(0, 80).map((e) => `<div class="inc-item ${/1/.test(e.blockage) ? 'has' : ''}">
      <div><b>${esc(short(e.road))} ${esc(e.dirLabel)} ${esc(km(e))}</b>　${esc(e.name || e.type)}${e.location ? `<span class="muted">（${esc(e.location)}）</span>` : ''}</div>
      <div>阻斷代碼 <code>${esc(e.blockageRaw || '（空）')}</code><span class="muted">　${esc(e.time)}</span></div></div>`).join('') || '<div class="muted">目前沒有事件</div>';
    $('#incCopy').hidden = !lines.length;
  });
  $('#incCopy').addEventListener('click', async () => {
    const text = `高公局事件原始資料（${new Date().toLocaleString('zh-TW', { hour12: false })}）\n` + lines.join('\n');
    try { await navigator.clipboard.writeText(text); $('#incCopy').textContent = '✅ 已複製'; }
    catch { $('#incCopy').textContent = '❌ 無法複製'; }
    setTimeout(() => { $('#incCopy').textContent = '複製全部'; }, 2000);
  });
}

// 導航地點（家／公司）：用目前位置或在地圖上點選；車機畫面讀同一份 localStorage
function initNavPlaces() {
  const NAMES = { home: '家', work: '公司' };
  const render = () => {
    const pl = getPlaces();
    document.querySelectorAll('.nav-place').forEach((el) => {
      const p = pl[el.dataset.key];
      el.querySelector('.np-st').textContent = p ? `✅ 已設定（${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}）` : '未設定';
    });
  };
  render();
  $('#settingsBtn').addEventListener('click', render);
  document.querySelectorAll('.nav-place').forEach((el) => {
    const key = el.dataset.key;
    el.querySelector('[data-act=here]').addEventListener('click', (ev) => {
      const b = ev.currentTarget;
      const save = (lat, lon) => { setPlace(key, { lat, lon }); render(); b.textContent = '✅ 已設定'; setTimeout(() => { b.textContent = '用目前位置'; }, 2000); };
      if (state.pos && Date.now() - state.pos.t < 60_000) { save(state.pos.lat, state.pos.lon); return; }
      b.textContent = '定位中…';
      navigator.geolocation?.getCurrentPosition((p) => save(p.coords.latitude, p.coords.longitude), () => { b.textContent = '❌ 無法定位'; setTimeout(() => { b.textContent = '用目前位置'; }, 2500); }, { enableHighAccuracy: true, timeout: 15000 });
    });
    el.querySelector('[data-act=clear]').addEventListener('click', () => { setPlace(key, null); render(); });
    el.querySelector('[data-act=pick]').addEventListener('click', () => {
      closeModal($('#settingsModal'));
      const tip = document.createElement('div');
      tip.className = 'pick-tip';
      tip.textContent = `點地圖選擇「${NAMES[key]}」的位置（點這裡取消）`;
      document.body.appendChild(tip);
      const done = () => { tip.remove(); state.map.off('click', onPick); };
      const onPick = (e) => { setPlace(key, { lat: e.latlng.lat, lon: e.latlng.lng }); done(); render(); L.popup().setLatLng(e.latlng).setContent(`已設定「${NAMES[key]}」`).openOn(state.map); };
      tip.addEventListener('click', done);
      state.map.on('click', onPick);
    });
  });
}

// 車道數／限速行車紀錄（車機畫面或背景語音記錄，存在同一個 App 的 localStorage）
const CAR_INFO_NAMES = { speed: '車速', model: '車型', compass: '指南針', car_gps: '車子的 GPS', accel: '車上加速度計', gyro: '車上陀螺儀', dark: '日夜模式', api: '車機版本', error: '錯誤' };
// 📹 行車記錄器探測（結果用 camLine 事件即時送出）
function initCam() {
  const sec = $('#camSec');
  if (!sec) return;
  if (!isAndroidApp()) { sec.remove(); return; }
  const outEl = $('#camOut');
  $('#camPass').value = localStorage.getItem('cam-pass') || ''; // 只存在這支手機，不進備份
  let lines = [], on = false;
  LaneAuto.addListener('camLine', ({ line }) => { if (!on) return; lines.push(line); outEl.textContent = lines.join('\n'); outEl.scrollTop = outEl.scrollHeight; });
  $('#camProbe').addEventListener('click', async () => {
    lines = []; on = true; outEl.textContent = '開始…';
    const b = $('#camProbe'); b.disabled = true; b.textContent = '探測中…';
    try { localStorage.setItem('cam-pass', $('#camPass').value); await LaneAuto.dashcamProbe({ pass: $('#camPass').value.trim() }); } catch (e) { lines.push(`❌ ${e.message || e}`); outEl.textContent = lines.join('\n'); }
    on = false; b.disabled = false; b.textContent = '開始探測記錄器';
  });
  $('#camView').addEventListener('click', () => { localStorage.setItem('cam-pass', $('#camPass').value); LaneAuto.dashcamPreview({ pass: $('#camPass').value.trim() }).catch((e) => { outEl.textContent = `❌ ${e.message || e}`; }); });
  $('#camBrake').addEventListener('click', () => LaneAuto.rearTest().then(() => { outEl.textContent = '已送出：車機會顯示後鏡頭 8 秒'; }).catch((e) => { outEl.textContent = `❌ ${e.message || e}`; }));
  $('#camLow').addEventListener('click', () => LaneAuto.rearTest({ low: true }).then(() => { outEl.textContent = '已送出：約 2 秒後顯示後鏡頭，10 秒後「加速」自動收起'; }).catch((e) => { outEl.textContent = `❌ ${e.message || e}`; }));
  let lowOn = false;
  const showLow = (r) => { lowOn = r.low; $('#camLowSw').textContent = `低速自動顯示：${lowOn ? '開' : '關'}`; };
  LaneAuto.rearLow({}).then(showLow).catch(() => {});
  $('#camLowSw').addEventListener('click', () => LaneAuto.rearLow({ low: !lowOn }).then(showLow).catch(() => {}));
  $('#camCopy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(`記錄器探測結果\n${outEl.textContent}`); $('#camCopy').textContent = '✅ 已複製'; } catch { $('#camCopy').textContent = '❌ 無法複製'; }
    setTimeout(() => { $('#camCopy').textContent = '複製結果'; }, 2000);
  });
}

$('#appBuild').textContent = `目前版本：${__BUILD__}`;

// 🔧 OBD 測試：選已配對的藍牙接收器 → 跑一次 → 結果可複製給開發者
async function initObd() {
  const sec = $('#obdSec');
  if (!sec) return;
  if (!isAndroidApp()) { sec.remove(); return; }
  const sel = $('#obdDev'), outEl = $('#obdOut');
  const load = async () => {
    try {
      const { devices } = await LaneAuto.obdDevices();
      // 自動選 OBD 接收器（不要選到車機、耳機）：名稱有 OBD／ELM／V-LINK 等才選；都沒有就不預選，讓使用者自己挑
      const pick = devices.find((d) => d.address === 'usb') || devices.find((d) => /OBD|ELM|V-?LINK|KROWN|ST-?6|VGATE|IOS-?VLINK|ANDROID-?VLINK/i.test(d.name) && !/MULTIMEDIA|SYNC|AUDIO|HEADSET|BUDS/i.test(d.name));
      sel.innerHTML = devices.length
        ? (pick ? '' : '<option value="">— 請選 OBD 接收器 —</option>') + devices.map((d) => `<option value="${esc(d.address)}"${d === pick ? ' selected' : ''}>${esc(d.name)}${d.address === 'usb' ? '' : `（${esc(d.address.slice(-5))}）`}</option>`).join('')
        : '<option value="">（沒有已配對的藍牙裝置）</option>';
    } catch (e) {
      sel.innerHTML = '<option value="">需要藍牙權限</option>';
      try { await LaneAuto.request({ name: 'bluetooth' }); } catch { /* ignore */ }
    }
  };
  $('#obdRefresh').addEventListener('click', load);
  $('#settingsBtn').addEventListener('click', load, { once: true });
  let lines = [];
  LaneAuto.addListener('obdLine', ({ line }) => { lines.push(line); outEl.textContent = lines.join('\n'); outEl.scrollTop = outEl.scrollHeight; });
  $('#obdStart').addEventListener('click', async () => {
    if (!sel.value) { outEl.textContent = '請先在手機「設定 → 藍牙」配對接收器，再按 ↻'; return; }
    lines = []; outEl.textContent = '開始…';
    const b = $('#obdStart'); b.disabled = true; b.textContent = '測試中…';
    try { await LaneAuto.obdTest({ address: sel.value }); } catch (e) { lines.push(`❌ ${e.message || e}`); outEl.textContent = lines.join('\n'); }
    b.disabled = false; b.textContent = '開始測試';
  });
  $('#obdGear').addEventListener('click', async () => {
    if (!sel.value) { outEl.textContent = '請先選接收器'; return; }
    lines = []; outEl.textContent = '開始…';
    const b = $('#obdGear'); b.disabled = true; b.textContent = '記錄中…';
    try { await LaneAuto.obdGear({ address: sel.value }); } catch (e) { lines.push(`❌ ${e.message || e}`); outEl.textContent = lines.join('\n'); }
    b.disabled = false; b.textContent = '檔位對照測試';
  });
  $('#obdBrake').addEventListener('click', async () => {
    if (!sel.value) { outEl.textContent = '請先選接收器'; return; }
    lines = []; outEl.textContent = '開始…（引擎發動、停在安全的地方、打 P 檔）';
    const b = $('#obdBrake'); b.disabled = true; b.textContent = '測試中…';
    try { await LaneAuto.obdBrake({ address: sel.value }); } catch (e) { lines.push(`❌ ${e.message || e}`); outEl.textContent = lines.join('\n'); }
    b.disabled = false; b.textContent = '胎壓・電瓶・煞車';
  });
  $('#obdBlis').addEventListener('click', async () => {
    if (!sel.value) { outEl.textContent = '請先選接收器'; return; }
    lines = []; outEl.textContent = '開始…（引擎要發動）';
    const b = $('#obdBlis'); b.disabled = true; b.textContent = '測試中…';
    try { await LaneAuto.obdBroadcast({ address: sel.value }); } catch (e) { lines.push(`❌ ${e.message || e}`); outEl.textContent = lines.join('\n'); }
    b.disabled = false; b.textContent = '盲點訊號';
  });
  $('#obdSwitch').addEventListener('click', async () => {
    if (!sel.value) { outEl.textContent = '請先選接收器'; return; }
    lines = []; outEl.textContent = '開始…（引擎發動、停車打 P 檔）';
    const b = $('#obdSwitch'); b.disabled = true; b.textContent = '測試中…';
    try { await LaneAuto.obdSwitch({ address: sel.value }); } catch (e) { lines.push(`❌ ${e.message || e}`); outEl.textContent = lines.join('\n'); }
    b.disabled = false; b.textContent = '切換測試';
  });
  $('#obdCopy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(`OBD 測試結果（版本 ${__BUILD__}）\n${outEl.textContent}`); $('#obdCopy').textContent = '✅ 已複製'; } catch { $('#obdCopy').textContent = '❌ 無法複製'; }
    setTimeout(() => { $('#obdCopy').textContent = '複製結果'; }, 2000);
  });
}

// 🧾 車機畫面紀錄（黑屏、重建等過程；出問題時複製給開發者）
async function initCarDiag() {
  const row = $('#carDiagRow');
  if (!row) return;
  if (!isAndroidApp()) { row.remove(); return; }
  const status = async () => {
    try { const { log } = await LaneAuto.carDiag(); const n = (log || '').trim().split('\n').filter(Boolean).length; $('#carDiagStatus').textContent = `🧾 車機畫面紀錄：${n} 筆`; return log || ''; } catch { return ''; }
  };
  status();
  $('#settingsBtn').addEventListener('click', status);
  $('#carDiagCopy').addEventListener('click', async () => {
    const log = await status();
    try { await navigator.clipboard.writeText(`車機畫面紀錄（版本 ${__BUILD__}）\n${log}`); $('#carDiagCopy').textContent = '✅ 已複製'; } catch { $('#carDiagCopy').textContent = '❌ 無法複製'; }
    setTimeout(() => { $('#carDiagCopy').textContent = '複製'; }, 2000);
  });
}

function renderCarSpeedTest() {
  const box = $('#carInfoTest');
  if (box) {
    try {
      const r = JSON.parse(localStorage.getItem('car-info-test') || 'null');
      box.innerHTML = r ? `<div class="sub">🚗 車輛資訊測試（${esc(r.at)}）</div>` + Object.entries(r.items).map(([k, v]) => { v = String(v).replace(/(\S+)\s+\1(?=\s|$)/, '$1'); return `<div class="ci-row"><span>${esc(CAR_INFO_NAMES[k] || k)}</span><span class="${v.startsWith('✓') ? 'ok' : 'no'}">${esc(v)}</span></div>`; }).join('')
        : '<div class="sub">🚗 車輛資訊測試：尚未測試（連上 Android Auto 開啟車機畫面，約 15 秒後自動完成）</div>';
    } catch { /* ignore */ }
  }
  const el = $('#carSpdTest');
  if (!el) return;
  try {
    const r = JSON.parse(localStorage.getItem('car-speed-test') || 'null');
    if (r) el.textContent = `🚗 車輛車速測試（${r.at}）：${r.ok ? '✅ ' : '❌ '}${r.note}`;
    const q = JSON.parse(localStorage.getItem('car-speed-src') || 'null');
    if (q) el.textContent += `\n車速種類：${q.src === 'disp' ? '儀表顯示車速（跟儀表板一致）' : '原始車速（實際速度，通常比儀表板低一點）'}${q.hz ? `・車子每秒送約 ${q.hz} 次` : ''}（${q.at}）`;
  } catch { /* ignore */ }
}

// 行車紀錄統計（車機畫面記錄，存在同一個 App 的儲存空間）
function renderTrips() {
  const box = $('#tripStats');
  if (!box) return;
  const list = getTrips();
  if (!list.length) { box.innerHTML = '<div class="sub">還沒有紀錄（連上 Android Auto 或開車載模式開一趟就會有）</div>'; return; }
  const st = tripStats(list);
  const hm = (sec) => { const m = Math.round(sec / 60); return m >= 60 ? `${Math.floor(m / 60)} 小時 ${m % 60} 分` : `${m} 分`; };
  const day = (ms) => { const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()}（${'日一二三四五六'[d.getDay()]}）${d.toTimeString().slice(0, 5)}`; };
  const table = (rows) => `<div class="ts-grid">${rows.map((r) => `<div class="ts-cell ${r.n ? '' : 'empty'}"><b>${esc(r.label)}</b>${r.n ? `<span>${r.avg} km/h</span><small>${r.n} 趟・平均塞 ${r.jamMin} 分</small>` : '<small>沒有紀錄</small>'}</div>`).join('')}</div>`;
  const recent = list.slice(0, 8).map((t) => {
    const worst = [...(t.jams || [])].sort((a, b) => b.sec - a.sec)[0];
    return `<div class="ts-trip"><b>${day(t.start)}</b><span>${(t.dist / 1000).toFixed(1)} 公里・${hm(t.dur)}・平均 ${t.avg} km/h・最快 ${t.max}</span>${worst ? `<small>🚗 塞最久：${esc(worst.road)} ${worst.dir === 'S' ? '南下' : '北上'} ${worst.from ?? ''}K 附近 ${hm(worst.sec)}${t.jams.length > 1 ? `（共 ${t.jams.length} 處）` : ''}</small>` : '<small>一路順暢</small>'}</div>`;
  }).join('');
  const spots = st.spots.length ? `<div class="ts-h">最常塞的地方</div>${st.spots.map((x) => `<div class="ts-trip"><b>${esc(x.road)} ${x.dir === 'S' ? '南下' : '北上'} ${x.km}～${x.km + 2}K</b><small>塞過 ${x.n} 次・總共 ${hm(x.sec)}</small></div>`).join('')}` : '';
  box.innerHTML = `<div class="sub">共 ${st.total} 趟</div><div class="ts-h">星期幾比較塞（平均速度越低越塞）</div>${table(st.weekday)}<div class="ts-h">哪個時段比較塞</div>${table(st.slots)}${spots}<div class="ts-h">最近幾趟</div>${recent}`;
}

// ── 備份與還原：存成 JSON 檔，用手機的分享選單存到雲端（Google 雲端硬碟／iCloud／LINE…）──
const BACKUP_KEYS = ['nav-places', 'nav-recent', 'trips', 'layer-habit', 'lane-log', 'drive-settings', 'car-voice', 'car-view', 'car-north', 'car-sharp'];
async function backupSave() {
  const data = { app: 'Time Master', v: 1, at: new Date().toISOString(), items: {} };
  for (const k of BACKUP_KEYS) { const v = localStorage.getItem(k); if (v != null) data.items[k] = v; }
  const name = `TimeMaster備份-${new Date().toISOString().slice(0, 10)}.json`;
  const text = JSON.stringify(data);
  const file = new File([text], name, { type: 'application/json' });
  // Android／iOS App：先寫到 App 的暫存資料夾，再叫出系統分享選單（可以選 Google 雲端硬碟、LINE…）
  if (Capacitor.isNativePlatform()) {
    try {
      const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem');
      const { Share } = await import('@capacitor/share');
      const w = await Filesystem.writeFile({ path: name, data: text, directory: Directory.Cache, encoding: Encoding.UTF8 });
      await Share.share({ title: name, files: [w.uri], dialogTitle: '把備份存到雲端' });
      $('#bkStatus').textContent = `✅ 已產生備份（${Object.keys(data.items).length} 項）`;
    } catch (e) { if (!/cancel/i.test(e?.message || '')) $('#bkStatus').textContent = `❌ 備份失敗：${e?.message || e}`; }
    return;
  }
  try {
    if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: name }); $('#bkStatus').textContent = `✅ 已產生備份（${Object.keys(data.items).length} 項）`; return; }
  } catch (e) { if (e?.name === 'AbortError') return; }
  // 不能分享檔案（例如 Android App 內）：分享文字，或直接下載
  try {
    if (navigator.share) { await navigator.share({ title: name, text }); $('#bkStatus').textContent = '✅ 已分享備份內容（還原時貼上或存成 .json 檔）'; return; }
  } catch (e) { if (e?.name === 'AbortError') return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  $('#bkStatus').textContent = `✅ 已下載備份檔 ${name}`;
}
function backupLoad(text) {
  let data;
  try { data = JSON.parse(text); } catch { $('#bkStatus').textContent = '❌ 不是正確的備份檔'; return; }
  if (!data?.items || !['Time Master', '國道即時車道'].includes(data.app)) { $('#bkStatus').textContent = '❌ 不是這個 App 的備份檔'; return; }
  let n = 0;
  for (const [k, v] of Object.entries(data.items)) { if (BACKUP_KEYS.includes(k) && typeof v === 'string') { localStorage.setItem(k, v); n++; } }
  $('#bkStatus').textContent = `✅ 已還原 ${n} 項（備份時間 ${new Date(data.at).toLocaleString('zh-TW', { hour12: false })}）`;
  renderTrips();
}

function initLaneLog() {
  $('#bkSave').addEventListener('click', backupSave);
  $('#bkLoad').addEventListener('click', () => {
    // Android App 內有些手機選不到檔案：也接受直接貼上備份內容
    $('#bkFile').click();
  });
  $('#bkFile').addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (f) backupLoad(await f.text());
    e.target.value = '';
  });
  renderTrips();
  $('#settingsBtn').addEventListener('click', renderTrips);
  $('#tripClear').addEventListener('click', () => { if (confirm('確定清除所有行車紀錄？')) { clearTrips(); renderTrips(); } });
  renderCarSpeedTest();
  $('#settingsBtn').addEventListener('click', renderCarSpeedTest);
  const read = () => { try { return JSON.parse(localStorage.getItem('lane-log') || '[]'); } catch { return []; } };
  const status = () => { const n = read().length; $('#laneLogStatus').textContent = n ? `目前有 ${n} 筆紀錄（${read()[0].t} 起）` : '目前沒有紀錄（開車經過國道偵測器時會自動記錄）'; };
  status();
  $('#settingsBtn').addEventListener('click', status);
  $('#laneLogCopy').addEventListener('click', async () => {
    const log = read();
    const short = (r) => r.replace('國道', '國').replace('號', '');
    const text = `車道數／限速行車紀錄（${log.length} 筆）\n` + log.map((e) => `${e.t}｜${short(e.road)} ${e.dir === 'S' ? '南下/東向' : '北上/西向'} ${Number(e.km).toFixed(1)}K｜車道 ${e.lanes}（編號 ${e.ids}）${e.sh != null ? `｜路肩開放 ${e.sh}` : ''}｜限速 ${e.lim ?? '無'}${e.src ? `（${e.src}）` : ''}${e.layer ? `｜層 ${e.layer}` : ''}｜${e.vd}｜${e.info}${e.cms ? `｜看板：${e.cms}` : ''}`).join('\n');
    try { await navigator.clipboard.writeText(text); $('#laneLogCopy').textContent = '✅ 已複製'; }
    catch { $('#laneLogCopy').textContent = '❌ 無法複製'; }
    setTimeout(() => { $('#laneLogCopy').textContent = '複製紀錄'; }, 2000);
  });
  $('#laneLogClear').addEventListener('click', () => { localStorage.removeItem('lane-log'); status(); });
}

// ── 車載模式（iPhone／網頁版）──
// 在按下按鈕的「當下」解鎖語音、開螢幕常亮（iPhone 規定要在點擊時），再把車機畫面蓋在手機畫面上，
// 車機畫面要說話時交給這個頁面唸 → 一進車載模式就自動有語音，不用再點一次
function webSpeak(text) {
  if (!('speechSynthesis' in window)) return;
  mixWithMusic();
  const u = new SpeechSynthesisUtterance(text); u.lang = 'zh-TW';
  speechSynthesis.speak(u);
}
// Android App 的車載模式語音：用手機原生語音（排隊唸，不打斷前一句）；
// Android Auto 背景播報正在跑時（它已經在唸同樣的提醒）就不重複唸
async function nativeSay(text) {
  try { await TextToSpeech.speak({ text, lang: 'zh-TW', rate: 1.0, category: 'playback', queueStrategy: 1 }); } catch { /* ignore */ }
}
function openCarMode() {
  if (document.getElementById('carFrame')) return;
  const android = isAndroidApp();
  if (android) {
    nativeSay('車載模式已啟動');
    window.__speak = (t) => { if (!state.driveSvcRunning) nativeSay(t); };
    window.__keepAwake = () => LaneAuto.keepScreenOn({ on: true }).catch(() => {});
    window.__releaseAwake = () => LaneAuto.keepScreenOn({ on: false }).catch(() => {});
    window.__keepAwake();
    window.__feedsLoc = true;
    const poll = async () => { try { state.driveSvcRunning = !!(await LaneAuto.getStatus()).running; } catch { /* ignore */ } };
    poll(); state.driveSvcPoll = setInterval(poll, 15_000);
    startTracking({ fine: true });
  } else {
    // iPhone：動作感測（煞車力道、隧道推算用）要在點擊當下取得允許
    try { if (typeof DeviceMotionEvent?.requestPermission === 'function') DeviceMotionEvent.requestPermission().catch(() => {}); } catch { /* ignore */ }
    webSpeak('車載模式已啟動');
    keepAwake();
    window.__speak = webSpeak;
    window.__keepAwake = keepAwake;
    window.__releaseAwake = releaseAwake;
  }
  const f = document.createElement('iframe');
  f.id = 'carFrame';
  f.src = './car.html?mode=car&embed=1';
  f.setAttribute('allow', 'geolocation; screen-wake-lock; autoplay');
  f.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0;z-index:9999;background:#0b1220';
  document.body.append(f);
  document.documentElement.style.overflow = 'hidden';
}
window.__closeCarMode = () => {
  document.getElementById('carFrame')?.remove();
  document.documentElement.style.overflow = '';
  if (isAndroidApp()) {
    window.__releaseAwake?.();
    window.__feedsLoc = false;
    clearInterval(state.driveSvcPoll);
    TextToSpeech.stop().catch(() => {});
    startTracking({ fine: false }); // 定位回到平常的省電頻率
  } else {
    releaseAwake();
    speechSynthesis?.cancel?.();
  }
  localStorage.removeItem('engine-alive'); // 手機頁的提醒馬上恢復
};

function initSettings() {
  // 車載模式：把手機當車機用（iPhone／網頁版；Android 也可以——例如車機螢幕要放 Google 地圖時）
  $('#carModeBtn').hidden = false;
  $('#carModeBtn').addEventListener('click', openCarMode);
  initAuto();
  initIncidents();
  initLaneLog();
  initCarDiag();
  initObd();
  initCam();
  initNavPlaces();
  // 🧭 搜尋地址導航：選好地點 → 車機畫面（Android Auto／車載模式）接手導航
  $('#navSearchBtn').addEventListener('click', () => openNavSearch({
    near: state.pos && Date.now() - state.pos.t < 600_000 ? state.pos : null,
    onPick: (p) => {
      requestNav(p);
      const t = document.createElement('div');
      t.className = 'ns-done';
      t.textContent = document.getElementById('carFrame') ? `🧭 開始導航到「${p.name}」` : `🧭 已送出「${p.name}」：開啟車載模式或連上 Android Auto 就會開始導航（10 分鐘內有效）`;
      document.body.appendChild(t); setTimeout(() => t.remove(), 5000);
    },
  }));
  $('#settingsBtn').addEventListener('click', openSettings);
  $('#stShow').addEventListener('change', (e) => { $('#stSecret').type = e.target.checked ? 'text' : 'password'; });
  const read = () => ({ enabled: $('#stEnabled').checked, clientId: $('#stId').value.trim(), clientSecret: $('#stSecret').value.trim() });
  const readDrive = () => ({ autoLocate: $('#dvAuto').checked, notify: $('#dvNotify').checked, background: $('#dvBg').checked, voice: $('#dvVoice').checked });
  $('#stTest').addEventListener('click', async () => {
    const s = read();
    if (!s.clientId || !s.clientSecret) { $('#stResult').textContent = '請先填入 Client Id 與 Client Secret'; return; }
    $('#stResult').textContent = '連線測試中…（約 10–30 秒）';
    $('#stTest').disabled = true;
    try {
      const r = await testTdx(s);
      $('#stResult').innerHTML = `✅ 連線成功：${r.roads} 條省道／快速公路、${r.points} 個偵測點、${r.cctvs} 支監視器`;
    } catch (e) {
      $('#stResult').innerHTML = `❌ ${esc(e.message || e)}`;
    } finally { $('#stTest').disabled = false; }
  });
  // 行車模式的勾選：一勾就立刻存（以前要按最下面「儲存」才存，按 ✕ 關掉就沒記住）
  for (const id of ['#dvAuto', '#dvNotify', '#dvBg', '#dvVoice']) {
    $(id).addEventListener('change', () => {
      const before = JSON.stringify(getDrive());
      saveDrive(readDrive());
      if (JSON.stringify(getDrive()) !== before && id !== '#dvVoice') startTracking();
    });
  }
  $('#stSave').addEventListener('click', async () => {
    saveTdxSettings(read());
    const before = JSON.stringify(getDrive());
    saveDrive(readDrive());
    if (JSON.stringify(getDrive()) !== before) startTracking();
    closeModal($('#settingsModal'));
    $('#updated').textContent = '重新載入中…';
    await refresh();
  });
}

function openSettings() {
  const s = getTdxSettings();
  $('#stEnabled').checked = s.enabled || !s.clientId;
  $('#stId').value = s.clientId;
  $('#stSecret').value = s.clientSecret;
  $('#stResult').textContent = '';
  const d = getDrive();
  $('#dvAuto').checked = d.autoLocate; $('#dvNotify').checked = d.notify; $('#dvBg').checked = d.background; $('#dvVoice').checked = d.voice;
  $('#settingsModal').hidden = false;
  renderAutoStatus();
}

// ── 區段詳情（隧道 / 國道）──────────────────────────
function laneCardsHtml(lanes, rec, n) {
  return lanes.map((l) => {
    const lv = level(l.avgSpeed);
    return `<div class="lane-card" style="--lv:${lv?.color}">
      ${rec?.laneId === l.laneId ? '<span class="tag">建議</span>' : ''}
      <div class="ln">${laneName(l.laneId, n)}</div>
      <div class="sp">${l.avgSpeed}<small> km/h</small></div>
      <div class="lv">${lv?.label || ''}</div>
    </div>`;
  }).join('') || '<div class="sub">此方向目前沒有車道偵測資料</div>';
}

function recBannerHtml(sec) {
  const rec = sec?.sum?.recommend;
  if (!rec) return { cls: 'same', html: '目前沒有偵測器資料' };
  const warn = sec.noLaneChange ? '<span class="warn">⚠ 雪山隧道全程禁止變換車道（雙白實線），請在坪林／頭城入口前就切到建議車道</span>' : '';
  return { cls: rec.laneId == null ? 'same' : '', html: `${rec.laneId == null ? '➖' : '✅'} ${esc(rec.text)}${warn}` };
}

function openSection(spec) {
  state.openSpec = spec;
  $('#tunnelModal').hidden = false;
  updateSectionModal(true);
}

function updateSectionModal(rebuild) {
  const sec = getSection(state.openSpec);
  if (!sec) return;
  const { lanes } = sec.sum;
  const n = sec.sum.laneCount || Math.max(2, ...lanes.map((l) => l.laneId + 1));
  $('#tmTitle').textContent = sec.title;
  $('#tmSub').textContent = sec.sub;
  const b = recBannerHtml(sec);
  $('#tmRec').className = `rec-banner ${b.cls}`; $('#tmRec').innerHTML = b.html;
  $('#tmLanes').innerHTML = laneCardsHtml(lanes, sec.sum.recommend, n);

  const speeds = Array.from({ length: n }, (_, i) => lanes.find((l) => l.laneId === i)?.avgSpeed ?? null);
  const recLane = sec.sum.recommend?.laneId ?? null;
  if (rebuild || !state.sectionRenderer) {
    state.sectionRenderer?.stop();
    state.sectionRenderer = new TunnelRenderer($('#tmCanvas'), { lanes: speeds, levels: level, noLaneChange: sec.noLaneChange, recommendLane: recLane, openRoad: sec.openRoad, scene: sec.scene });
    state.sectionRenderer.start();
  } else {
    state.sectionRenderer.setScene(sec.scene);
    state.sectionRenderer.setLanes(speeds, recLane);
  }

  // 路段熱圖：列 = 車道，欄 = 偵測器位置（行車順序）
  const segs = sec.segments;
  if (!segs.length) { $('#tmHeat').innerHTML = '<div class="sub">無路段資料</div>'; }
  else {
    let html = `<div class="heat-row km"><span class="hl">行車方向 →</span>${segs.map((s) => `<div class="heat-cell">${Number.isFinite(s.km) ? `${s.km.toFixed(1)}K` : '—'}</div>`).join('')}</div>`;
    for (const l of lanes) {
      html += `<div class="heat-row"><span class="hl">${laneName(l.laneId, n)}</span>${segs.map((s) => {
        const x = s.lanes.find((y) => y.laneId === l.laneId);
        return x ? `<div class="heat-cell" style="background:${level(x.speed)?.color}">${Math.round(x.speed)}</div>` : '<div class="heat-cell" style="background:#334155;color:#94a3b8">–</div>';
      }).join('')}</div>`;
    }
    $('#tmHeat').innerHTML = html;
  }
  $('#tmCams').innerHTML = sec.cams.map((c, i) => `<button class="cam-chip" data-i="${i}">📷 ${esc(c.name)}</button>`).join('') || '<div class="sub">此路段沒有監視器</div>';
  $('#tmCams').querySelectorAll('.cam-chip').forEach((el) => el.addEventListener('click', () => openCam(sec.cams[+el.dataset.i])));
}

// ── 監視器 ─────────────────────────────────────────
// 監視器 → 所屬區段（在隧道內就開隧道，否則開國道前方路段）
function camSpec(cam) {
  const dir = cam.dir ? dirGroup(cam.dir) : state.dir;
  const t = config.tunnels.find((x) => cam.road.includes(x.road) && cam.km >= x.km[0] - 0.4 && cam.km <= x.km[1] + 0.4);
  if (t) return { kind: 'tunnel', id: t.id, dir };
  return { kind: 'road', road: cam.road, dir, km: cam.km };
}

function nearestPoint(cam) {
  const dir = cam.dir ? dirGroup(cam.dir) : state.dir;
  const pts = state.traffic?.roads?.[cam.road]?.dirs?.[dir] || [];
  if (!pts.length) return null;
  const p = pts.reduce((a, b) => (Math.abs(b.km - cam.km) < Math.abs(a.km - cam.km) ? b : a));
  return Math.abs(p.km - cam.km) <= 3 ? { p, dir } : null;
}

function openCam(cam) {
  const spec = camSpec(cam);
  state.openCam = { cam, spec };
  $('#camModal').hidden = false;
  $('#cmTitle').textContent = `📷 ${cam.name}`;
  const r = state.traffic?.roads?.[cam.road];
  $('#cmSub').textContent = `${r?.short || cam.road}・${cam.dir ? roadDirLabel(r, dirGroup(cam.dir)) : ''}・${Number.isFinite(cam.km) ? `${cam.km.toFixed(1)}K` : ''}`;
  $('#cmOpenSection').textContent = spec.kind === 'tunnel' ? '查看整條隧道車道 ›' : `查看前方 ${AHEAD_KM} 公里車道 ›`;
  const view = $('#cmView');
  state.camRenderer?.stop(); state.camRenderer = null;
  clearInterval(state.camSnapTimer); state.camSnapTimer = null;
  view.innerHTML = '';
  if (cam.simulated || !cam.streamUrl) {
    const c = document.createElement('canvas');
    view.appendChild(c);
    state.camRenderer = new TunnelRenderer(c, {
      lanes: localSpeeds(cam), levels: level, noLaneChange: false, recommendLane: null, camera: true, openRoad: spec.kind !== 'tunnel',
      scene: spec.kind === 'tunnel' ? { tunnelId: spec.id } : { road: cam.road || spec.road, km: Math.round(cam.km || 0), dir: spec.dir },
      camLabel: `${cam.name}`,
    });
    state.camRenderer.start();
  } else {
    if (/\.m3u8(\?|$)/i.test(cam.streamUrl)) {
      const v = document.createElement('video');
      Object.assign(v, { src: cam.streamUrl, autoplay: true, muted: true, playsInline: true, controls: false });
      v.onerror = () => { view.innerHTML = `<div class="err">此監視器為 HLS 串流，裝置無法直接播放<br><a href="${esc(cam.streamUrl)}" target="_blank" rel="noopener" style="color:#93c5fd">直接開啟串流</a></div>`; };
      view.appendChild(v);
      updateCamLanes();
      return;
    }
    const img = new Image();
    img.alt = cam.name;
    img.onerror = () => {
      // 串流失敗 → 改用快照圖每 3 秒更新
      if (cam.imageUrl && !state.camSnapTimer) {
        const snap = () => { img.src = `${cam.imageUrl}${cam.imageUrl.includes('?') ? '&' : '?'}t=${Date.now()}`; };
        state.camSnapTimer = setInterval(snap, 3000); snap();
        return;
      }
      view.innerHTML = `<div class="err">監視器畫面暫時無法載入<br>（高公局可能維修中）<br><a href="${esc(cam.streamUrl)}" target="_blank" rel="noopener" style="color:#93c5fd">直接開啟串流</a></div>`;
    };
    // 網頁版（iPhone 主畫面）：http 串流經 /cctv 中繼，避免被 https 頁面擋下
    const viaProxy = !Capacitor.isNativePlatform() && cam.streamUrl.startsWith('http:') && /freeway\.gov\.tw/.test(cam.streamUrl);
    img.src = viaProxy ? `./cctv?url=${encodeURIComponent(cam.streamUrl)}` : cam.streamUrl;
    view.appendChild(img);
  }
  updateCamLanes();
}

function localSpeeds(cam) {
  const np = nearestPoint(cam);
  if (!np) return [null, null];
  const n = Math.max(np.p.laneTotal || 1, ...np.p.lanes.map((l) => l.laneId + 1));
  return Array.from({ length: n }, (_, i) => {
    const l = np.p.lanes.find((x) => x.laneId === i);
    return l ? Math.round(l.speed) : null;
  });
}

function updateCamLanes() {
  const { cam } = state.openCam;
  const np = nearestPoint(cam);
  if (np) {
    const sum = summarize([np.p], np.p.laneTotal || 1);
    $('#cmLanes').innerHTML = laneCardsHtml(sum.lanes, sum.recommend, sum.laneCount);
    const b = recBannerHtml({ sum });
    $('#cmRec').className = `rec-banner small ${b.cls}`;
    $('#cmRec').innerHTML = `<div style="font-weight:600;font-size:12px;opacity:.8;margin-bottom:2px">監視器附近（${np.p.km.toFixed(1)}K 偵測器）</div>${b.html}`;
  } else {
    $('#cmLanes').innerHTML = '<div class="sub">附近沒有車道偵測器</div>';
    $('#cmRec').className = 'rec-banner small same'; $('#cmRec').textContent = '附近沒有車道偵測器資料';
  }
  state.camRenderer?.setLanes(localSpeeds(cam), null);
}

function closeModal(m) {
  m.hidden = true;
  if (m.id === 'tunnelModal') { state.sectionRenderer?.stop(); state.sectionRenderer = null; state.openSpec = null; }
  if (m.id === 'camModal') { clearInterval(state.camSnapTimer); state.camSnapTimer = null; state.camRenderer?.stop(); state.camRenderer = null; state.openCam = null; $('#cmView').innerHTML = ''; }
}

// ── 語音播報（給乘客 / 免手持） ─────────────────────
async function speak() {
  const ids = state.dir === 'S' ? config.tripToYilan : [...config.tripToYilan].reverse();
  const parts = ids.map((id) => {
    const t = tunnelById(id); const d = state.traffic?.tunnels?.[id]?.[state.dir];
    if (!d?.lanes?.length) return `${t.name}沒有資料`;
    const lv = level(d.avg);
    const rec = d.recommend?.laneId == null ? '各車道差不多' : `建議走${laneName(d.recommend.laneId, d.laneCount)}`;
    return `${t.name}，${lv?.label}，平均${d.avg}公里，${rec}`;
  });
  sayText(`${state.dir === 'S' ? '往宜蘭' : '往台北'}隧道路況。${parts.join('。')}。`, true);
}

async function sayText(text, alertOnError = false) {
  try {
    if (Capacitor.isNativePlatform()) {
      // App 內用手機原生語音（Android WebView 沒有內建語音合成）
      await TextToSpeech.stop();
      await TextToSpeech.speak({ text, lang: 'zh-TW', rate: 1.0, category: 'playback' });
    } else {
      mixWithMusic();
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'zh-TW'; u.rate = 1.05;
      speechSynthesis.speak(u);
    }
  } catch (e) {
    if (alertOnError) alert(`語音播報失敗：${e.message || e}`);
  }
}

// 開啟 App 的載入動畫（只在冷啟動播一次）：開機音真正開始響時動畫才開始（對齊）；iPhone 沒聲音就 1.5 秒內照常開始
// 主畫面的載入（地圖、路況）很吃效能，會讓動畫一開始卡卡的 → 動畫開始 1.8 秒、粒子聚成 Logo 後（靜止停頓那段）才開始載入
// 車機畫面（Android Auto）正開著：手機這邊只播動畫、不放開機音（聲音已經在車上播過，不會疊兩次）
const CAR_ON = Date.now() - Number(localStorage.getItem('car-alive') || 0) < 15_000;
const BOOT = playBootAnim({
  waitSound: !CAR_ON,
  onStart: () => setTimeout(init, 1800),
  onFirstFrame: () => { if (CAR_ON) return; try { const a = new Audio('./boot.mp3'); a.volume = 1; a.addEventListener('playing', () => BOOT.go(), { once: true }); a.play().catch(() => BOOT.go()); } catch { BOOT.go(); } },
});
if (!BOOT) init();
