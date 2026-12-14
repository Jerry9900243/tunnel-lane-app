import 'leaflet/dist/leaflet.css';
import './style.css';
import L from 'leaflet';
import { Capacitor } from '@capacitor/core';
import { TextToSpeech } from '@capacitor-community/text-to-speech';
import { TunnelRenderer } from './tunnel-renderer.js';
import { config, getTraffic } from './data/index.js';

const FORCE_DEMO = new URLSearchParams(location.search).has('demo');

const REFRESH_MS = 60_000;
const $ = (s) => document.querySelector(s);
const state = { config: null, traffic: null, dir: 'S', map: null, layers: null, tunnelRenderer: null, camRenderer: null, openTunnel: null, openCam: null };

// ── 共用 ───────────────────────────────────────────
function level(speed) {
  if (speed == null) return null;
  return state.config.levels.find((l) => l.min == null || speed >= l.min);
}
function laneName(id, count) {
  if (count <= 1) return '車道';
  if (id === 0) return '內側車道';
  if (id === count - 1) return '外側車道';
  return count === 3 ? '中線車道' : `第${id + 1}車道`;
}
const laneCount = (t, lanes) => Math.max(t.lanes, ...(lanes || []).map((l) => l.laneId + 1));
const tunnelById = (id) => state.config.tunnels.find((t) => t.id === id);
const dirData = (id, dir = state.dir) => state.traffic?.tunnels?.[id]?.[dir];
function avg(lanes) {
  if (!lanes?.length) return null;
  return Math.round(lanes.reduce((s, l) => s + l.avgSpeed, 0) / lanes.length);
}
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function dirLabel(t, dir = state.dir) { return t.dirs?.[dir] || (dir === 'S' ? '南下' : '北上'); }

// ── 初始化 ─────────────────────────────────────────
async function init() {
  const syncTop = () => document.documentElement.style.setProperty('--top', `${document.querySelector('.topbar').offsetHeight}px`);
  syncTop(); window.addEventListener('resize', syncTop);
  state.config = config;
  initMap();
  renderLegend();
  document.querySelectorAll('.dir-toggle button').forEach((b) =>
    b.addEventListener('click', () => {
      state.dir = b.dataset.dir;
      document.querySelectorAll('.dir-toggle button').forEach((x) => x.classList.toggle('active', x === b));
      renderAll();
      if (state.openTunnel) openTunnel(state.openTunnel);
    }),
  );
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => closeModal(b.closest('.modal'))));
  document.querySelectorAll('.modal').forEach((m) => m.addEventListener('click', (e) => { if (e.target === m) closeModal(m); }));
  $('#sheetHandle').addEventListener('click', () => $('#sheet').classList.toggle('collapsed'));
  $('#speakBtn').addEventListener('click', speak);
  $('#cmOpenTunnel').addEventListener('click', () => {
    const id = state.openCam?.tunnelId;
    closeModal($('#camModal'));
    if (id) openTunnel(id);
  });
  await refresh();
  setInterval(refresh, REFRESH_MS);
}

async function refresh() {
  try {
    state.traffic = await getTraffic({ forceDemo: FORCE_DEMO });
  } catch (e) {
    $('#updated').textContent = '連線失敗，稍後重試';
    return;
  }
  const b = $('#modeBadge');
  b.className = `badge ${state.traffic.mode}`;
  b.textContent = state.traffic.mode === 'live' ? '即時・高公局' : '示範資料';
  b.title = state.traffic.reason || '';
  const t = new Date(state.traffic.updatedAt);
  $('#updated').textContent = `更新 ${t.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' })}・每分鐘自動更新`;
  renderAll();
  // 更新已開啟的視窗（保留動畫中的車輛）
  if (state.openTunnel) updateTunnelModal(state.openTunnel, false);
  if (state.openCam) updateCamLanes();
}

function renderAll() {
  renderMapLayers();
  renderTrip();
}

// ── 地圖 ───────────────────────────────────────────
function initMap() {
  const map = L.map('map', { zoomControl: false, attributionControl: true }).setView([24.97, 121.62], 11);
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
  state.layers = L.layerGroup().addTo(map);
  map.on('zoomend', () => state.traffic && renderMapLayers());
  const all = state.config.tunnels.flatMap((t) => t.coords);
  map.fitBounds(L.latLngBounds(all).pad(0.15), { paddingTopLeft: [0, 70], paddingBottomRight: [0, window.innerWidth < 900 ? 220 : 0] });
}

function renderMapLayers() {
  const g = state.layers;
  g.clearLayers();
  const z = state.map.getZoom();
  const detail = z >= 13; // 放大後才顯示每支監視器與常駐標籤
  for (const t of state.config.tunnels) {
    const d = dirData(t.id);
    const a = avg(d?.lanes);
    const lv = level(a);
    const color = lv?.color || '#64748b';
    L.polyline(t.coords, { color: '#000', weight: 12, opacity: 0.55 }).addTo(g);
    const line = L.polyline(t.coords, { color, weight: 8, opacity: 0.95 }).addTo(g);
    line.on('click', () => openTunnel(t.id));
    const mid = t.coords[Math.floor((t.coords.length - 1) / 2)];
    const tip = `${t.name} ${a != null ? `${a} km/h・${lv.label}` : ''}`;
    if (detail) {
      line.bindTooltip(tip, { permanent: true, direction: 'top', className: 'tunnel-label', offset: [0, -6] });
      for (const cam of state.traffic?.tunnels?.[t.id]?.cctvs || []) {
        if (!Number.isFinite(cam.lat) || !Number.isFinite(cam.lon)) continue;
        const icon = L.divIcon({ className: '', html: `<div class="cam-marker ${cam.simulated ? 'sim' : ''}">📷</div>`, iconSize: [26, 26], iconAnchor: [13, 13] });
        L.marker([cam.lat, cam.lon], { icon, title: cam.name }).addTo(g).on('click', () => openCam(t.id, cam));
      }
    } else {
      // 縮小時：每條隧道一個圓點（顯示平均速度），點擊開啟詳情
      const icon = L.divIcon({ className: '', html: `<div class="t-dot" style="--c:${color}"><b>${a ?? '–'}</b><span>${t.name.replace('隧道', '')}</span></div>`, iconSize: [0, 0] });
      L.marker(mid, { icon, title: tip }).addTo(g).on('click', () => openTunnel(t.id));
    }
  }
}

function renderLegend() {
  const lv = state.config.levels;
  const range = ['≥ 60', '40–60', '20–40', '< 20'];
  $('#legend').innerHTML = lv.map((l, i) => `<div><i style="background:${l.color}"></i>${l.label} <span style="color:#94a3b8">${range[i]}</span></div>`).join('');
}

// ── 行程面板 ───────────────────────────────────────
function tripItemHtml(t) {
  const d = dirData(t.id);
  const lanes = d?.lanes || [];
  const a = avg(lanes);
  const lv = level(a);
  const rec = d?.recommend;
  const n = laneCount(t, lanes);
  const recText = !rec ? '無資料' : rec.laneId == null ? '各車道差不多' : `建議 ${laneName(rec.laneId, n)}`;
  return `<button class="trip-item" data-id="${t.id}" style="--lv:${lv?.color || '#475569'}">
    <div class="name">${esc(t.name)}<small>${t.roadShort} ${t.km[0]}K–${t.km[1]}K・${dirLabel(t)}</small></div>
    <div class="rec ${rec?.laneId == null ? 'same' : ''}">${recText}</div>
    <div class="mini-road ${t.noLaneChange ? 'solid' : ''}">
      ${lanes.map((l) => `<div class="mini-lane ${rec?.laneId === l.laneId ? 'best' : ''}" style="background:${level(l.avgSpeed)?.color}">${l.avgSpeed}</div>`).join('') || '<div class="mini-lane" style="background:#475569;color:#cbd5e1">尚無車道資料</div>'}
    </div>
  </button>`;
}

function renderTrip() {
  const trip = state.config.tripToYilan.map(tunnelById);
  const ordered = state.dir === 'S' ? trip : [...trip].reverse();
  $('#tripTitle').textContent = state.dir === 'S' ? '🚗 去宜蘭：國5 隧道車道建議' : '🚗 回台北：國5 隧道車道建議';
  $('#tripList').innerHTML = ordered.map(tripItemHtml).join('');
  const others = state.config.tunnels.filter((t) => !state.config.tripToYilan.includes(t.id));
  $('#otherList').innerHTML = others.map(tripItemHtml).join('');
  document.querySelectorAll('.trip-item').forEach((el) => el.addEventListener('click', () => openTunnel(el.dataset.id)));
}

// ── 隧道詳情 ───────────────────────────────────────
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

function recBannerHtml(t, d) {
  const rec = d?.recommend;
  if (!rec) return { cls: 'same', html: '目前沒有偵測器資料' };
  const warn = t.noLaneChange ? '<span class="warn">⚠ 雪山隧道全程禁止變換車道（雙白實線），請在坪林／頭城入口前就切到建議車道</span>' : '';
  return { cls: rec.laneId == null ? 'same' : '', html: `${rec.laneId == null ? '➖' : '✅'} ${esc(rec.text)}${warn}` };
}

function openTunnel(id) {
  state.openTunnel = id;
  $('#tunnelModal').hidden = false;
  updateTunnelModal(id, true);
}

function updateTunnelModal(id, rebuild) {
  const t = tunnelById(id);
  const d = dirData(id);
  const lanes = d?.lanes || [];
  $('#tmTitle').textContent = `${t.roadShort} ${t.name}`;
  $('#tmSub').textContent = `${dirLabel(t)}・${t.km[0]}K–${t.km[1]}K（約 ${(t.km[1] - t.km[0]).toFixed(1)} 公里）・各車道平均車速`;
  const b = recBannerHtml(t, d);
  $('#tmRec').className = `rec-banner ${b.cls}`; $('#tmRec').innerHTML = b.html;
  $('#tmLanes').innerHTML = laneCardsHtml(lanes, d?.recommend, laneCount(t, lanes));

  const nLanes = laneCount(t, lanes);
  const speeds = Array.from({ length: nLanes }, (_, i) => lanes.find((l) => l.laneId === i)?.avgSpeed ?? null);
  const names = speeds.map((_, i) => laneName(i, nLanes));
  if (rebuild || !state.tunnelRenderer) {
    state.tunnelRenderer?.stop();
    state.tunnelRenderer = new TunnelRenderer($('#tmCanvas'), {
      lanes: speeds, levels: level, noLaneChange: !!t.noLaneChange, recommendLane: d?.recommend?.laneId ?? null, laneNames: names,
    });
    state.tunnelRenderer.start();
  } else {
    state.tunnelRenderer.setLanes(speeds, d?.recommend?.laneId ?? null);
  }

  // 路段熱圖：列 = 車道，欄 = 偵測器位置
  const segs = d?.segments || [];
  if (!segs.length) { $('#tmHeat').innerHTML = '<div class="sub">無路段資料</div>'; }
  else {
    const ids = lanes.map((l) => l.laneId);
    let html = `<div class="heat-row km"><span class="hl">行車方向 →</span>${segs.map((s) => `<div class="heat-cell">${s.km.toFixed(1)}K</div>`).join('')}</div>`;
    for (const lid of ids) {
      html += `<div class="heat-row"><span class="hl">${laneName(lid, laneCount(t, lanes))}</span>${segs.map((s) => {
        const l = s.lanes.find((x) => x.laneId === lid);
        return l ? `<div class="heat-cell" style="background:${level(l.speed)?.color}">${Math.round(l.speed)}</div>` : '<div class="heat-cell" style="background:#334155;color:#94a3b8">–</div>';
      }).join('')}</div>`;
    }
    $('#tmHeat').innerHTML = html;
  }
  const cams = state.traffic?.tunnels?.[id]?.cctvs || [];
  $('#tmCams').innerHTML = cams.map((c, i) => `<button class="cam-chip" data-i="${i}">📷 ${esc(c.name)}</button>`).join('') || '<div class="sub">無監視器</div>';
  $('#tmCams').querySelectorAll('.cam-chip').forEach((el) => el.addEventListener('click', () => openCam(id, cams[+el.dataset.i])));
}

// ── 監視器 ─────────────────────────────────────────
function openCam(tunnelId, cam) {
  const t = tunnelById(tunnelId);
  state.openCam = { tunnelId, cam };
  $('#camModal').hidden = false;
  $('#cmTitle').textContent = `📷 ${cam.name}`;
  $('#cmSub').textContent = `${t.roadShort} ${t.name}・${cam.dir ? dirLabel(t, cam.dir) : ''}・${cam.km?.toFixed?.(1) ?? ''}K`;
  const view = $('#cmView');
  state.camRenderer?.stop(); state.camRenderer = null;
  clearInterval(state.camSnapTimer); state.camSnapTimer = null;
  view.innerHTML = '';
  if (cam.simulated || !cam.streamUrl) {
    const c = document.createElement('canvas');
    view.appendChild(c);
    const local = localLanes(tunnelId, cam);
    state.camRenderer = new TunnelRenderer(c, {
      lanes: fullLanes(t, local), levels: level, noLaneChange: !!t.noLaneChange, recommendLane: null, camera: true,
      camLabel: `${cam.id} ${t.name} ${cam.km?.toFixed?.(1)}K`,
    });
    state.camRenderer.start();
  } else {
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
    const viaProxy = !Capacitor.isNativePlatform() && cam.streamUrl.startsWith('http:');
    img.src = viaProxy ? `./cctv?url=${encodeURIComponent(cam.streamUrl)}` : cam.streamUrl;
    view.appendChild(img);
  }
  updateCamLanes();
}

const fullLanes = (t, local) => Array.from({ length: laneCount(t, local) }, (_, i) => local.find((l) => l.laneId === i)?.speed ?? null);

// 監視器附近（最近的偵測器）各車道車速
function localLanes(tunnelId, cam) {
  const dir = cam.dir || state.dir;
  const d = dirData(tunnelId, dir);
  const segs = d?.segments || [];
  if (!segs.length) return (d?.lanes || []).map((l) => ({ laneId: l.laneId, speed: l.avgSpeed }));
  const near = segs.reduce((a, b) => (Math.abs(b.km - cam.km) < Math.abs(a.km - cam.km) ? b : a));
  return near.lanes.map((l) => ({ laneId: l.laneId, speed: Math.round(l.speed) })).sort((a, b) => a.laneId - b.laneId);
}

function updateCamLanes() {
  const { tunnelId, cam } = state.openCam;
  const t = tunnelById(tunnelId);
  const dir = cam.dir || state.dir;
  const d = dirData(tunnelId, dir);
  const local = localLanes(tunnelId, cam);
  $('#cmLanes').innerHTML = laneCardsHtml(local.map((l) => ({ laneId: l.laneId, avgSpeed: l.speed })), null, laneCount(t, local));
  const b = recBannerHtml(t, d);
  $('#cmRec').className = `rec-banner small ${b.cls}`;
  $('#cmRec').innerHTML = `<div style="font-weight:600;font-size:12px;opacity:.8;margin-bottom:2px">整條隧道（${dirLabel(t, dir)}）</div>${b.html}`;
  state.camRenderer?.setLanes(fullLanes(t, local), null);
}

function closeModal(m) {
  m.hidden = true;
  if (m.id === 'tunnelModal') { state.tunnelRenderer?.stop(); state.tunnelRenderer = null; state.openTunnel = null; }
  if (m.id === 'camModal') { clearInterval(state.camSnapTimer); state.camSnapTimer = null; state.camRenderer?.stop(); state.camRenderer = null; state.openCam = null; $('#cmView').innerHTML = ''; }
}

// ── 語音播報（給乘客 / 免手持） ─────────────────────
async function speak() {
  const ids = state.dir === 'S' ? state.config.tripToYilan : [...state.config.tripToYilan].reverse();
  const parts = ids.map((id) => {
    const t = tunnelById(id); const d = dirData(id);
    if (!d?.lanes?.length) return `${t.name}沒有資料`;
    const lv = level(avg(d.lanes));
    const rec = d.recommend?.laneId == null ? '各車道差不多' : `建議走${laneName(d.recommend.laneId, laneCount(t, d.lanes))}`;
    return `${t.name}，${lv?.label}，平均${avg(d.lanes)}公里，${rec}`;
  });
  const text = `${state.dir === 'S' ? '往宜蘭' : '往台北'}隧道路況。${parts.join('。')}。`;
  try {
    if (Capacitor.isNativePlatform()) {
      // App 內用手機原生語音（Android WebView 沒有內建語音合成）
      await TextToSpeech.stop();
      await TextToSpeech.speak({ text, lang: 'zh-TW', rate: 1.0, category: 'playback' });
    } else {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'zh-TW'; u.rate = 1.05;
      speechSynthesis.speak(u);
    }
  } catch (e) {
    alert(`語音播報失敗：${e.message || e}`);
  }
}

init();
