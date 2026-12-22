// 車機右側地圖（向量地圖版）
// 用 MapLibre GL 即時繪製 OpenStreetMap 向量圖資（OpenFreeMap 免費提供，不需金鑰）：
//  - 字是用手機字型即時畫出來的，不是圖片 → 任何縮放、旋轉、3D 傾斜都清楚
//  - 地圖轉向時路名自動保持正的
//  - 中文字用手機內建字型（不必下載中文字型檔）
// 手機不支援 WebGL 時回傳 null，由 car.js 改用原本的 Leaflet 點陣地圖
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';

const TILES = 'https://tiles.openfreemap.org/planet';
const GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';
const CJK_FONT = '"Noto Sans CJK TC","Noto Sans TC","PingFang TC","Heiti TC","Microsoft JhengHei","Droid Sans Fallback",sans-serif';

export function webglOk() {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch { return false; }
}

// 夜間深藍配色（跟車機畫面一致），道路比一般深色地圖亮，路名白字黑邊
const C = {
  bg: '#0f1a2b', water: '#12314d', green: '#122434', building: '#182539',
  motorway: '#5b6f94', motorwayCase: '#0a1220', trunk: '#4a5c7e', primary: '#42536f', secondary: '#38475f', minor: '#2b3850', service: '#243044',
  rail: '#2f3c52', label: '#eef2f7', labelDim: '#b8c4d6', halo: '#08101c',
};
const z = (...stops) => ['interpolate', ['exponential', 1.5], ['zoom'], ...stops];
const cls = (...c) => ['match', ['get', 'class'], c, true, false];
const notTunnel = ['!=', ['get', 'brunnel'], 'tunnel'];
const isTunnel = ['==', ['get', 'brunnel'], 'tunnel'];

function roadLayers() {
  const defs = [
    // [id, classes, color, widths(z10,z14,z18), minzoom]
    ['service', ['service', 'track'], C.service, [0, 0.8, 7], 14],
    ['minor', ['minor'], C.minor, [0, 1.6, 12], 12],
    ['secondary', ['secondary', 'tertiary'], C.secondary, [0.8, 3, 16], 9],
    ['primary', ['primary'], C.primary, [1.2, 4, 19], 8],
    ['trunk', ['trunk'], C.trunk, [1.6, 5, 22], 6],
    ['motorway', ['motorway'], C.motorway, [2, 6, 26], 5],
  ];
  const out = [];
  // 先畫所有外框再畫內線（交流道交會處才不會被框線切斷）
  for (const [id, c, , w, minzoom] of defs) {
    out.push({ id: `road-${id}-case`, type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: Math.max(minzoom, 11),
      filter: ['all', cls(...c), notTunnel], layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': C.motorwayCase, 'line-width': z(10, w[0] + 1, 14, w[1] + 2, 18, w[2] + 4) } });
  }
  for (const [id, c, color, w, minzoom] of defs) {
    out.push({ id: `road-${id}`, type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom,
      filter: ['all', cls(...c), notTunnel], layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': color, 'line-width': z(10, w[0], 14, w[1], 18, w[2]) } });
  }
  // 隧道：淡一點的虛線
  out.unshift({ id: 'road-tunnel', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 10,
    filter: ['all', cls('motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor'), isTunnel],
    paint: { 'line-color': C.trunk, 'line-opacity': 0.55, 'line-dasharray': [1.5, 1], 'line-width': z(10, 1, 14, 3, 18, 14) } });
  return out;
}

// 字體大小：k = 大字 1.4／標準 1.15（車機螢幕小，基本就比手機大）
function labelLayers(k) {
  const fontB = ['Noto Sans Bold'], fontR = ['Noto Sans Regular'];
  const halo = { 'text-halo-color': C.halo, 'text-halo-width': 2.2, 'text-halo-blur': 0 };
  return [
    { id: 'lbl-road-minor', type: 'symbol', source: 'omt', 'source-layer': 'transportation_name', minzoom: 15,
      filter: cls('minor', 'service', 'tertiary'),
      layout: { 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-font': fontR, 'text-size': z(15, 11 * k, 18, 14 * k),
        'text-rotation-alignment': 'map', 'text-pitch-alignment': 'viewport', 'text-max-angle': 35, 'symbol-spacing': 280, 'text-padding': 4 },
      paint: { 'text-color': C.labelDim, ...halo } },
    { id: 'lbl-road', type: 'symbol', source: 'omt', 'source-layer': 'transportation_name', minzoom: 12,
      filter: cls('motorway', 'trunk', 'primary', 'secondary'),
      layout: { 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-font': fontB, 'text-size': z(12, 11 * k, 15, 13 * k, 18, 16 * k),
        'text-rotation-alignment': 'map', 'text-pitch-alignment': 'viewport', 'text-max-angle': 35, 'symbol-spacing': 320, 'text-padding': 6 },
      paint: { 'text-color': C.label, ...halo } },
    { id: 'lbl-place-small', type: 'symbol', source: 'omt', 'source-layer': 'place', minzoom: 13,
      filter: ['match', ['get', 'class'], ['suburb', 'quarter', 'neighbourhood', 'village', 'hamlet'], true, false],
      layout: { 'text-field': ['get', 'name'], 'text-font': fontR, 'text-size': z(13, 11 * k, 17, 14 * k), 'text-padding': 8,
        'text-pitch-alignment': 'viewport' },
      paint: { 'text-color': C.labelDim, ...halo } },
    { id: 'lbl-place', type: 'symbol', source: 'omt', 'source-layer': 'place', minzoom: 7,
      filter: ['match', ['get', 'class'], ['city', 'town'], true, false],
      layout: { 'text-field': ['get', 'name'], 'text-font': fontB, 'text-size': z(8, 12 * k, 14, 16 * k), 'text-padding': 10,
        'text-pitch-alignment': 'viewport' },
      paint: { 'text-color': C.label, ...halo } },
  ];
}

function baseStyle(k) {
  return {
    version: 8,
    glyphs: GLYPHS,
    sources: {
      omt: { type: 'vector', url: TILES, attribution: '© <a href="https://openfreemap.org">OpenFreeMap</a> © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' },
      traffic: { type: 'geojson', data: empty() },
      dots: { type: 'geojson', data: empty() },
      tlabels: { type: 'geojson', data: empty() },
      route: { type: 'geojson', data: empty() },
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': C.bg } },
      { id: 'green', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: cls('wood', 'grass', 'farmland'), paint: { 'fill-color': C.green, 'fill-opacity': 0.6 } },
      { id: 'park', type: 'fill', source: 'omt', 'source-layer': 'park', paint: { 'fill-color': C.green, 'fill-opacity': 0.6 } },
      { id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: { 'fill-color': C.water } },
      { id: 'waterway', type: 'line', source: 'omt', 'source-layer': 'waterway', minzoom: 10, paint: { 'line-color': C.water, 'line-width': z(10, 1, 16, 4) } },
      { id: 'building', type: 'fill', source: 'omt', 'source-layer': 'building', minzoom: 15, paint: { 'fill-color': C.building, 'fill-opacity': 0.8 } },
      { id: 'rail', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 11, filter: cls('rail', 'transit'), paint: { 'line-color': C.rail, 'line-width': z(11, 1, 17, 3) } },
      ...roadLayers(),
      // ── 導航路線（藍色，路況彩色線畫在它上面 → 國道上看起來是「藍框＋路況色」）──
      { id: 'route-case', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#0b3a8a', 'line-width': z(10, 7, 14, 12, 18, 22) } },
      { id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#3b82f6', 'line-width': z(10, 4.5, 14, 9, 18, 17) } },
      // ── 路況（本 App 自己的資料） ──
      { id: 'traffic-shadow', type: 'line', source: 'traffic', filter: ['==', ['get', 'dash'], 1],
        layout: { 'line-cap': 'butt' }, paint: { 'line-color': '#000', 'line-opacity': 0.5, 'line-width': ['+', ['get', 'w'], 5] } },
      // 路況線：深色外框＋較粗、不透明的路況色（地圖放大時也看得清楚是綠／黃／紅）
      { id: 'traffic-case', type: 'line', source: 'traffic', filter: ['!=', ['get', 'dash'], 1],
        layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#05080f', 'line-opacity': 0.85, 'line-width': ['+', ['*', ['get', 'w'], 1.3], 4] } },
      { id: 'traffic', type: 'line', source: 'traffic', filter: ['!=', ['get', 'dash'], 1],
        layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-opacity': 0.95, 'line-width': ['*', ['get', 'w'], 1.3] } },
      { id: 'traffic-dash', type: 'line', source: 'traffic', filter: ['==', ['get', 'dash'], 1],
        layout: { 'line-cap': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': ['get', 'w'], 'line-dasharray': [0.2, 1.4] } },
      { id: 'traffic-hit', type: 'line', source: 'traffic', paint: { 'line-color': '#000', 'line-opacity': 0, 'line-width': 26 } },
      ...labelLayers(k),
      { id: 'dots', type: 'circle', source: 'dots',
        paint: { 'circle-radius': ['get', 'r'], 'circle-color': ['get', 'color'], 'circle-stroke-color': '#0b1220', 'circle-stroke-width': 2, 'circle-pitch-alignment': 'viewport' } },
      { id: 'tlabels', type: 'symbol', source: 'tlabels',
        layout: { 'text-field': ['get', 'text'], 'text-font': ['Noto Sans Bold'], 'text-size': 13 * k, 'text-anchor': 'center', 'text-padding': 2, 'text-allow-overlap': false },
        paint: { 'text-color': '#fff', 'text-halo-color': '#0b1220', 'text-halo-width': 3 } },
    ],
  };
}

// 星空背景（開場用）：隨機星點，畫一次存成圖片
let starUrl = '';
function starfield() {
  if (starUrl) return starUrl;
  const W = 1024, H = 512, cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  const bg = g.createRadialGradient(W * 0.5, H * 0.55, 0, W * 0.5, H * 0.55, W * 0.7);
  bg.addColorStop(0, '#0a1430'); bg.addColorStop(1, '#01030a');
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 420; i++) {
    const r = rnd() < 0.92 ? 0.5 + rnd() * 0.7 : 1.2 + rnd() * 0.9;
    g.globalAlpha = 0.35 + rnd() * 0.65;
    g.fillStyle = rnd() < 0.15 ? '#bfdbfe' : '#ffffff';
    g.beginPath(); g.arc(rnd() * W, rnd() * H, r, 0, Math.PI * 2); g.fill();
  }
  starUrl = cv.toDataURL('image/png');
  return starUrl;
}

function empty() { return { type: 'FeatureCollection', features: [] }; }

/**
 * 建立向量地圖。overlay 資料格式跟 Leaflet 版共用（car.js buildOverlays()）。
 * @returns {GlCarMap|null}
 */
export function createGlMap(container, { big = true, onFail } = {}) {
  if (!webglOk()) return null;
  try { return new GlCarMap(container, big, onFail); } catch (e) { console.warn('向量地圖無法啟動', e); return null; }
}

class GlCarMap {
  constructor(container, big, onFail) {
    this.k = big ? 1.4 : 1.15;
    this.handlers = { line: [], dot: [] };
    this.pins = [];
    this.map = new maplibregl.Map({
      container, style: baseStyle(this.k), center: [121.6, 25.0], zoom: 9,
      attributionControl: false, pitchWithRotate: false, dragRotate: false, touchPitch: false,
      maxPitch: 60, fadeDuration: 0, localIdeographFontFamily: CJK_FONT,
      // 畫面像素比：車機螢幕解析度低，至少用 2 倍畫，字邊緣更銳利（手機自己是 3 倍就用 3 倍）
      pixelRatio: Math.max(2, Math.min(3, window.devicePixelRatio || 1)),
    });
    this.map.touchZoomRotate.disableRotation();
    // 版權標示放右上角、收合成小 ⓘ（不擋住地圖下方按鈕）
    this.map.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-right');
    this.map.once('load', () => this.map.getContainer().querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'));
    this.dragging = { enable: () => this.map.dragPan.enable(), disable: () => this.map.dragPan.disable() };
    // 圖資一直載不到（沒有網路以外的原因，例如被擋）→ 通知改回點陣地圖
    let errs = 0, oks = 0;
    this.map.on('error', (e) => { if (!oks && ++errs === 8) onFail?.(e?.error); });
    this.map.on('sourcedata', (e) => { if (e.sourceId === 'omt' && e.tile) oks++; });
    this.map.on('webglcontextlost', () => onFail?.(new Error('webglcontextlost')));
    for (const id of ['traffic-hit']) {
      this.map.on('click', id, (e) => { const f = e.features?.[0]; this.handlers.line[f?.properties?.h]?.(e.lngLat); });
    }
    this.map.on('click', 'dots', (e) => { const f = e.features?.[0]; this.handlers.dot[f?.properties?.h]?.(); });
    this.ready = new Promise((r) => this.map.once('load', r));
  }

  on(ev, fn) { this.map.on(ev, fn); }
  getZoom() { return this.map.getZoom(); }
  getBearing() { return this.map.getBearing(); }
  getPitch() { return this.map.getPitch(); }
  size() { const c = this.map.getContainer(); return { x: c.clientWidth, y: c.clientHeight }; }
  resize() { this.map.resize(); }
  remove() { this.pins.forEach((m) => m.remove()); this.car?.remove(); this.map.remove(); }

  // 車子放在畫面高度 f（0~1）的位置：用 padding 讓中心點往下移，傾斜時也準
  camera({ lat, lon, zoom, bearing, pitch, f }) {
    const h = this.size().y;
    this.map.jumpTo({ center: [lon, lat], zoom, bearing, pitch, padding: { top: Math.max(0, h * (2 * f - 1)), bottom: 0, left: 0, right: 0 } });
  }
  panBy(dx, dy) { this.map.panBy([dx, dy], { animate: false }); }
  zoomBy(dz) { this.map.zoomTo(this.map.getZoom() + dz, { duration: 0 }); }
  zoomAround(x, y, f) {
    this.map.zoomTo(this.map.getZoom() + Math.log2(f), { duration: 0, around: this.map.unproject([x, y]) });
  }
  // ── 開場：從太空看立體地球（背後星空）→ 轉到台灣上空稍停 → 一路降到目前位置 ──
  // 鏡頭每一格自己算（不用內建 flyTo）：速度曲線可控、兩段之間在台灣上空自然放慢，橫移在低高度就做完，
  // 高度越低時鏡頭幾乎只往下降，不會橫掃（橫掃時圖資來不及載入最容易卡）
  earth(lat, lon) {
    const m = this.map;
    this.inSpace = true;
    const globe = () => {
      if (!this.inSpace) return;
      try {
        m.setProjection({ type: 'globe' });
        // 地球邊緣的大氣層光暈（高空才有，降到台灣高度後淡掉）
        m.setSky({ 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 4, 0.9, 7, 0] });
      } catch { /* 舊版不支援立體地球 */ }
    };
    if (m.isStyleLoaded()) globe(); else m.once('style.load', globe);
    const c = m.getContainer();
    c.classList.add('space');
    this.lite(true);
    if (!c.style.backgroundImage) c.style.backgroundImage = `url(${starfield()})`;
    m.jumpTo({ center: [(lon ?? 121) + 75, (lat ?? 23.7) - 8], zoom: 0.35, bearing: 0, pitch: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 } });
  }
  // 飛行時的「輕量模式」：最吃效能的是一直重新排版地名文字、和 2 倍解析度 → 飛行中先關掉文字、用 1 倍解析度，落地再恢復
  lite(on) {
    const m = this.map;
    const apply = () => {
      if (on) {
        if (this.liteOn || !this.inSpace) return;
        this.liteOn = { pr: m.getPixelRatio(), hidden: [] };
        try { m.setPixelRatio(1); } catch { /* ignore */ }
        for (const l of m.getStyle().layers) {
          if (l.type !== 'symbol') continue;
          if ((l.layout?.visibility ?? 'visible') === 'none') continue;
          m.setLayoutProperty(l.id, 'visibility', 'none'); this.liteOn.hidden.push(l.id);
        }
      } else {
        const st = this.liteOn;
        if (!st) return;
        this.liteOn = null;
        for (const id of st.hidden) if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', 'visible');
        try { m.setPixelRatio(st.pr); } catch { /* ignore */ }
      }
    };
    if (m.isStyleLoaded()) apply(); else m.once('style.load', apply);
  }
  // 離開開場的「太空」狀態：平面地圖、車子箭頭與路名恢復顯示。落地、放棄開場（太久沒定位）都走這裡；重複呼叫沒關係
  // home＝還不知道位置，先停在台灣上空
  land(home) {
    if (!this.inSpace) return;
    this.inSpace = false;
    const m = this.map;
    try { m.setProjection({ type: 'mercator' }); m.setSky({ 'atmosphere-blend': 0 }); } catch { /* ignore */ }
    m.getContainer().classList.remove('space');
    this.lite(false);
    if (home) m.jumpTo({ center: [120.95, 23.75], zoom: 6.6, bearing: 0, pitch: 0 });
  }
  flyIntro({ lat, lon, zoom, bearing, pitch, f, duration, onDone }) {
    const m = this.map, h = this.size().y;
    const padTop = Math.max(0, h * (2 * f - 1));
    const s0 = m.getCenter(), z0 = m.getZoom();
    const TW = { lng: 120.95, lat: 23.75 }, zTW = 6.6;
    const A = 0.46;                                    // 前 46%：太空 → 台灣上空；後 54%：台灣 → 目前位置
    // 速度曲線：前 25% 加速、中間等速、後 25% 減速（比一般緩動的最高速度低很多 → 每格畫面變化量平均，看起來更順）
    const eio = (x, a = 0.25) => {
      const v = 1 / (1 - a);
      if (x < a) return 0.5 * v * x * x / a;
      if (x > 1 - a) return 1 - 0.5 * v * (1 - x) * (1 - x) / a;
      return v * (a / 2 + (x - a));
    };
    const eo = (x) => 1 - Math.pow(1 - x, 3);
    const sm = (x) => x * x * (3 - 2 * x);
    const lerp = (a, b, t) => a + (b - a) * t;
    const lonTo = (a, b) => { let d = b - a; while (d > 180) d -= 360; while (d < -180) d += 360; return d; };
    const t0 = performance.now();
    let flat = false;
    const step = (now) => {
      if (!this.inSpace) return; // 已經用別的方式落地
      const u = Math.min(1, (now - t0) / duration);
      let cx, cy, z, br = 0, pt = 0, pad = 0;
      if (u < A) {
        const k = eio(u / A);
        z = lerp(z0, zTW, k);
        const kc = eo(u / A);                          // 地球先轉過來，再慢慢靠近
        cx = s0.lng + lonTo(s0.lng, TW.lng) * kc; cy = lerp(s0.lat, TW.lat, kc);
      } else {
        const v = (u - A) / (1 - A), k = eio(v);
        z = lerp(zTW, zoom, k);
        const kc = eo(Math.min(1, v / 0.7));           // 橫移在前 70% 做完（那時還在高空）
        cx = TW.lng + lonTo(TW.lng, lon) * kc; cy = lerp(TW.lat, lat, kc);
        const kl = sm(Math.max(0, (v - 0.55) / 0.45)); // 最後 45%：慢慢傾斜、轉到車頭方向、車子移到畫面下方
        br = bearing * kl; pt = pitch * kl; pad = padTop * kl;
      }
      // 降到 9 級高度時地球已經看起來是平的：換回平面地圖（立體地球在低空畫起來比較吃力；這個高度兩種畫法幾乎一樣，看不出切換）
      if (z > 9 && !flat) { flat = true; try { m.setProjection({ type: 'mercator' }); m.setSky({ 'atmosphere-blend': 0 }); } catch { /* ignore */ } }
      m.jumpTo({ center: [cx, cy], zoom: z, bearing: br, pitch: pt, padding: { top: pad, bottom: 0, left: 0, right: 0 } });
      if (u < 1) { requestAnimationFrame(step); return; }
      // 落地：回到平面地圖（這個高度看起來完全一樣，不會跳）、恢復文字與高解析度
      this.land();
      onDone?.();
    };
    requestAnimationFrame(step);
  }
  flat() { this.map.jumpTo({ bearing: 0, pitch: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 } }); }

  // 字體大小切換（大字／標準）：直接改字級，不會變糊
  setBig(big) {
    this.k = big ? 1.4 : 1.15;
    const apply = () => {
      for (const l of labelLayers(this.k)) this.map.setLayoutProperty(l.id, 'text-size', l.layout['text-size']);
      this.map.setLayoutProperty('tlabels', 'text-size', 13 * this.k);
    };
    if (this.map.isStyleLoaded()) apply(); else this.map.once('load', apply);
  }

  setCar(lat, lon, heading, html) {
    if (!this.car) {
      const el = document.createElement('div');
      el.innerHTML = html;
      // 箭頭貼在地面上（3D 時跟著傾斜），方向用真實方位角
      this.car = new maplibregl.Marker({ element: el.firstElementChild, rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat([lon, lat]).addTo(this.map);
    }
    this.car.setLngLat([lon, lat]);
    const rot = Math.round((heading || 0) * 2) / 2;
    if (this.car.__rot !== rot) { this.car.__rot = rot; this.car.setRotation(rot); }
  }
  hasCar() { return !!this.car; }

  setRoute(coords) {
    const apply = () => this.map.getSource('route')?.setData(coords?.length ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords.map(([a, b]) => [b, a]) } } : empty());
    if (this.map.isStyleLoaded()) apply(); else this.map.once('load', apply);
  }

  /** @param {{lines:any[], dots:any[], labels:any[], pins:any[]}} o */
  setOverlays(o) {
    const apply = () => {
      this.handlers = { line: [], dot: [] };
      const lf = o.lines.map((l) => {
        const h = l.onClick ? this.handlers.line.push(l.onClick) - 1 : -1;
        return { type: 'Feature', properties: { color: l.color, w: l.weight, op: l.opacity ?? 1, dash: l.dash ? 1 : 0, h },
          geometry: { type: 'LineString', coordinates: l.coords.map(([a, b]) => [b, a]) } };
      });
      const df = o.dots.map((d) => {
        const h = d.onClick ? this.handlers.dot.push(d.onClick) - 1 : -1;
        return { type: 'Feature', properties: { color: d.color, r: d.radius, h }, geometry: { type: 'Point', coordinates: [d.lon, d.lat] } };
      });
      const tf = o.labels.map((t) => ({ type: 'Feature', properties: { text: t.text }, geometry: { type: 'Point', coordinates: [t.lon, t.lat] } }));
      this.map.getSource('traffic').setData({ type: 'FeatureCollection', features: lf });
      this.map.getSource('dots').setData({ type: 'FeatureCollection', features: df });
      this.map.getSource('tlabels').setData({ type: 'FeatureCollection', features: tf });
      // 事件圖示（emoji）用 DOM 標記
      this.pins.forEach((m) => m.remove());
      this.pins = o.pins.map((p) => {
        const el = document.createElement('div');
        el.innerHTML = p.html;
        return new maplibregl.Marker({ element: el, pitchAlignment: 'viewport', rotationAlignment: 'viewport' }).setLngLat([p.lon, p.lat]).addTo(this.map);
      });
    };
    if (this.map.isStyleLoaded()) apply(); else this.map.once('load', apply);
  }
}
