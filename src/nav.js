// 導航（第一版：家 ↔ 公司）
// - 路線：開放街圖免費路線服務（OSRM，失敗改用 Valhalla），只送出發點與目的地座標
// - 不考慮即時塞車（免費服務沒有），國道上的車道建議照原本功能
// - 地點只存在手機（localStorage「nav-places」）

const OSRM = 'https://router.project-osrm.org/route/v1/driving';
const VALHALLA = 'https://valhalla1.openstreetmap.de/route';
const PLACES_KEY = 'nav-places';
const ACTIVE_KEY = 'nav-active';

export const PLACE_NAMES = { home: '家', work: '公司' };

export function getPlaces() {
  try { return JSON.parse(localStorage.getItem(PLACES_KEY) || '{}') || {}; } catch { return {}; }
}
export function setPlace(key, p) {
  const all = getPlaces();
  if (p) all[key] = { lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6), at: Date.now() };
  else delete all[key];
  localStorage.setItem(PLACES_KEY, JSON.stringify(all));
}

const R = 6371000, rad = (d) => (d * Math.PI) / 180;
function distM(a, b) {
  const dLat = rad(b[0] - a[0]), dLon = rad(b[1] - a[1]);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

// ── 轉彎說明（中文）──
const MOD = { left: '左轉', right: '右轉', 'slight left': '靠左', 'slight right': '靠右', 'sharp left': '向左急轉', 'sharp right': '向右急轉', uturn: '迴轉', straight: '直行' };
const KEEP = { left: '靠左', right: '靠右', 'slight left': '靠左', 'slight right': '靠右', 'sharp left': '靠左', 'sharp right': '靠右', straight: '直行' };
/** 回傳 { text, short, icon, silent } */
export function describe(st) {
  const m = st.mod || 'straight';
  const road = st.name || (st.ref ? st.ref : '');
  const to = road ? `，進入${road}` : '';
  switch (st.type) {
    case 'depart': return { text: road ? `沿${road}出發` : '出發', icon: '⬆', silent: true };
    case 'arrive': return { text: '抵達目的地', icon: '🏁' };
    case 'on ramp': return { text: `${KEEP[m] || '靠右'}上匝道${road ? `（${road}）` : ''}`, icon: m.includes('left') ? '↖' : '↗' };
    case 'off ramp': return { text: `${KEEP[m] || '靠右'}下交流道${road ? `（${road}）` : ''}`, icon: m.includes('left') ? '↖' : '↗' };
    case 'fork': return { text: `${KEEP[m] || '靠右'}行駛${road ? `，往${road}` : ''}`, icon: m.includes('left') ? '↖' : m.includes('right') ? '↗' : '⬆' };
    case 'merge': return { text: `匯入${road || '主線'}`, icon: m.includes('left') ? '↖' : '↗' };
    case 'end of road': return { text: `路底${MOD[m] || '轉彎'}${to}`, icon: m.includes('left') ? '↰' : '↱' };
    case 'roundabout': case 'rotary': return { text: `進入圓環，第 ${st.exit || 1} 個出口出去${to}`, icon: '⟳' };
    case 'exit roundabout': case 'exit rotary': return { text: `離開圓環${to}`, icon: '↗', silent: true };
    case 'new name': case 'continue': case 'notification':
      if (m === 'straight' || m === 'slight left' || m === 'slight right') return { text: `直行${to}`, icon: '⬆', silent: st.type !== 'continue' || m === 'straight' };
      return { text: `${MOD[m]}${to}`, icon: m.includes('left') ? '↰' : '↱' };
    default: // turn 等
      if (m === 'uturn') return { text: '迴轉', icon: '⤺' };
      if (m === 'straight') return { text: `直行${to}`, icon: '⬆', silent: true };
      return { text: `${MOD[m] || '轉彎'}${to}`, icon: m.includes('left') ? (m.includes('slight') ? '↖' : '↰') : (m.includes('slight') ? '↗' : '↱') };
  }
}

// ── 取得路線（統一格式）──
async function osrm(from, to, signal, alternatives = false) {
  const u = `${OSRM}/${from.lon},${from.lat};${to.lon},${to.lat}?overview=full&geometries=geojson&steps=true${alternatives ? '&alternatives=3' : ''}`;
  const r = await fetch(u, { signal });
  if (!r.ok) throw new Error(`OSRM HTTP ${r.status}`);
  const j = await r.json();
  if (j.code !== 'Ok' || !j.routes?.length) throw new Error(`OSRM ${j.code || '無路線'}`);
  const list = j.routes.map((rt) => {
    const coords = rt.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
    const steps = rt.legs[0].steps.map((s) => ({
      type: s.maneuver.type, mod: s.maneuver.modifier, exit: s.maneuver.exit, name: s.name || '', ref: s.ref || '', dest: s.destinations || '',
      loc: [s.maneuver.location[1], s.maneuver.location[0]], dist: s.distance, dur: s.duration,
    }));
    return { coords, steps, distance: rt.distance, duration: rt.duration, src: 'OSRM' };
  });
  return alternatives ? list : list[0];
}

function decodePolyline6(str) {
  const out = []; let i = 0, lat = 0, lon = 0;
  while (i < str.length) {
    for (const k of [0, 1]) {
      let b, shift = 0, res = 0;
      do { b = str.charCodeAt(i++) - 63; res |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const d = res & 1 ? ~(res >> 1) : res >> 1;
      if (k === 0) lat += d; else lon += d;
    }
    out.push([lat / 1e6, lon / 1e6]);
  }
  return out;
}
// Valhalla 轉彎種類 → 跟 OSRM 一樣的格式
const VT = {
  1: ['depart', 'straight'], 2: ['depart', 'right'], 3: ['depart', 'left'], 4: ['arrive', 'straight'], 5: ['arrive', 'right'], 6: ['arrive', 'left'],
  7: ['new name', 'straight'], 8: ['continue', 'straight'], 9: ['turn', 'slight right'], 10: ['turn', 'right'], 11: ['turn', 'sharp right'],
  12: ['turn', 'uturn'], 13: ['turn', 'uturn'], 14: ['turn', 'sharp left'], 15: ['turn', 'left'], 16: ['turn', 'slight left'],
  17: ['on ramp', 'straight'], 18: ['on ramp', 'right'], 19: ['on ramp', 'left'], 20: ['off ramp', 'right'], 21: ['off ramp', 'left'],
  22: ['fork', 'straight'], 23: ['fork', 'right'], 24: ['fork', 'left'], 25: ['merge', 'straight'], 26: ['roundabout', 'straight'], 27: ['exit roundabout', 'straight'],
  37: ['merge', 'right'], 38: ['merge', 'left'],
};
async function valhalla(from, to, signal) {
  const body = { locations: [{ lat: from.lat, lon: from.lon }, { lat: to.lat, lon: to.lon }], costing: 'auto', units: 'kilometers' };
  const r = await fetch(VALHALLA, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' }, signal });
  if (!r.ok) throw new Error(`Valhalla HTTP ${r.status}`);
  const j = await r.json();
  const leg = j.trip?.legs?.[0];
  if (!leg) throw new Error('Valhalla 無路線');
  const coords = decodePolyline6(leg.shape);
  const steps = leg.maneuvers.map((mv) => {
    const [type, mod] = VT[mv.type] || ['turn', 'straight'];
    // 路名：優先用文字名稱；只有編號（例如「1」）時當成國道編號
    const names = mv.street_names || mv.begin_street_names || [];
    const nm = names.find((n) => !/^\d+$/.test(n)) || (names[0] ? `國道${names[0]}號` : '');
    return { type, mod, exit: mv.roundabout_exit_count, name: nm, ref: '', loc: coords[mv.begin_shape_index], dist: mv.length * 1000, dur: mv.time };
  });
  return { coords, steps, distance: j.trip.summary.length * 1000, duration: j.trip.summary.time, src: 'Valhalla' };
}

/** 多條路線（OSRM 的替代路線；失敗改用 Valhalla 一條） */
export async function fetchRoutes(from, to) {
  try { return (await osrm(from, to, AbortSignal.timeout(20000), true)).map(prepare); } catch { /* 改用 Valhalla */ }
  return [await fetchRoute(from, to)];
}

const brg = (a, b) => { const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0])), x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) - Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1])); return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360; };
const angD = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

/**
 * 用即時車速估路線時間：走在國道／快速公路上的路段，改用偵測器現在的車速（每 300 公尺取樣，找同方向最近的偵測點）；
 * 其他路段照路線服務的估計。回傳秒數，並記在 rt.liveDur
 */
export function liveEstimate(rt, roads) {
  let total = 0;
  const { coords, cum, steps } = rt;
  for (let si = 0; si < steps.length; si++) {
    const st = steps[si], next = steps[si + 1];
    const road = roads && navRoadFor(st, roads);
    const pts = road && roads[road]?.dirs;
    if (!pts || !(st.dist > 200)) { total += st.dur || 0; continue; }
    const a = st.along, b = next ? next.along : rt.total;
    let tsum = 0, used = 0, ci = st.at || 0;
    for (let d = a; d < b; d += 300) {
      while (ci < coords.length - 2 && cum[ci + 1] < d) ci++;
      const p = coords[ci], q = coords[Math.min(coords.length - 1, ci + 1)];
      const h = brg(p, q);
      let best = null;
      for (const g of ['S', 'N']) {
        const arr = pts[g];
        for (let i = 0; i < arr.length - 1; i++) {
          const x = arr[i];
          if (!Number.isFinite(x.lat) || x.avg == null) continue;
          const dd = distM(p, [x.lat, x.lon]);
          if (dd > 1500 || (best && dd >= best.dd)) continue;   // 偵測器約 1～2 公里一支；道路已由路名決定，找最近的就好
          if (angD(h, brg([x.lat, x.lon], [arr[i + 1].lat, arr[i + 1].lon])) > 70) continue;
          best = { dd, v: x.avg };
        }
      }
      const seg = Math.min(300, b - d);
      if (best) { tsum += seg / (Math.max(5, Math.min(110, best.v)) / 3.6); used += seg; }
    }
    // 取樣到的部分用即時車速，其餘按路線服務的速度
    const rest = Math.max(0, (b - a) - used);
    total += tsum + (st.dist > 0 ? (st.dur * rest) / (b - a || 1) : 0);
  }
  rt.liveDur = total;
  return total;
}

/** 路線主要經過的道路（距離最長的路名） */
export function mainRoadName(rt) {
  const m = new Map();
  for (const st of rt.steps) if (st.name) m.set(st.name, (m.get(st.name) || 0) + (st.dist || 0));
  return [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
}

export async function fetchRoute(from, to) {
  const errs = [];
  for (const fn of [osrm, valhalla]) {
    try { return prepare(await fn(from, to, AbortSignal.timeout(20000))); } catch (e) { errs.push(e?.message || String(e)); }
  }
  throw new Error(`路線規劃失敗：${errs.join('；')}`);
}

// 累計距離、每個轉彎在路線上的位置
function prepare(rt) {
  const cum = [0];
  for (let i = 1; i < rt.coords.length; i++) cum.push(cum[i - 1] + distM(rt.coords[i - 1], rt.coords[i]));
  let k = 0;
  for (const st of rt.steps) {
    // 轉彎點在路線上的索引（往後找最近的點）
    let best = k, bd = Infinity;
    for (let i = k; i < Math.min(rt.coords.length, k + 4000); i++) {
      const d = distM(st.loc, rt.coords[i]);
      if (d < bd) { bd = d; best = i; }
      if (bd < 1 && i > best + 3) break;
    }
    st.at = best; st.along = cum[best]; k = best;
    Object.assign(st, describe(st));
  }
  rt.cum = cum;
  rt.total = cum[cum.length - 1];
  return rt;
}

/**
 * 導航中：每筆定位呼叫 update(loc)
 * 回傳 { next, dist, remain, remainDur, off, arrived, say }
 */
export class Navigator {
  constructor(route, dest, destKey) {
    this.rt = route; this.dest = dest; this.destKey = destKey;
    this.seg = 0; this.offN = 0; this.spoken = new Set(); this.started = Date.now();
  }

  update(loc) {
    const { coords, cum, steps } = this.rt;
    // 投影到路線（從上次位置附近往前找，避免繞回頭的路段誤配）
    const kx = 111320 * Math.cos(rad(loc.lat)), ky = 110570;
    let best = null;
    const lo = Math.max(0, this.seg - 10), hi = Math.min(coords.length - 1, this.seg + 400);
    for (let i = lo; i < hi; i++) {
      const a = coords[i], b = coords[i + 1];
      const ax = (a[1] - loc.lon) * kx, ay = (a[0] - loc.lat) * ky, bx = (b[1] - loc.lon) * kx, by = (b[0] - loc.lat) * ky;
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      if (!best || d < best.d - 0.5) best = { d, i, t };
    }
    if (!best) return { arrived: true };
    const along = cum[best.i] + best.t * (cum[best.i + 1] - cum[best.i]);
    const tol = 45 + Math.min(40, Number.isFinite(loc.acc) ? loc.acc : 15);
    // 偏離路線：連續 3 筆超過容許距離（且有在移動）
    if (best.d > tol && (loc.speed == null || loc.speed > 2)) this.offN++; else { this.offN = 0; this.seg = best.i; }
    const off = this.offN >= 3;
    const remain = Math.max(0, this.rt.total - along);
    const destD = distM([loc.lat, loc.lon], [this.dest.lat, this.dest.lon]);
    const arrived = remain < 30 || (destD < 40 && remain < 150);
    // 下一個要做的動作（跳過不用唸的「直行」）
    let next = steps.find((s) => s.along > along + 3 && !s.silent) || steps[steps.length - 1];
    const dist = Math.max(0, next.along - along);
    // 剩餘時間：依路線估計時間按比例
    const remainDur = this.rt.total ? (this.rt.duration * remain) / this.rt.total : 0;
    // 語音：遠距離預告＋接近時再提醒一次
    let say = null;
    if (!off && !arrived) {
      const v = loc.speed ?? 10;
      const far = v > 22 ? 1500 : v > 12 ? 600 : 300;
      const near = v > 22 ? 500 : v > 12 ? 200 : 80;
      const id = steps.indexOf(next);
      if (dist <= near && !this.spoken.has(`${id}n`)) {
        this.spoken.add(`${id}n`); this.spoken.add(`${id}f`);
        say = dist < 40 ? next.text : `前方 ${fmtDist(dist)}，${next.text}`;
        // 兩個動作很接近：一起唸（例如下交流道後馬上右轉）
        const after = steps.find((s) => s.along > next.along + 3 && !s.silent);
        if (after && after.along - next.along < 250 && after.type !== 'arrive') { say += `，接著${after.text}`; this.spoken.add(`${steps.indexOf(after)}f`); }
      } else if (dist <= far && dist > near * 1.6 && !this.spoken.has(`${id}f`)) {
        this.spoken.add(`${id}f`);
        say = `${fmtDist(dist)}後，${next.text}`;
      }
    }
    // 目前所在的路段（最後一個已經過的轉彎點）→ 路名（例如「中山高速公路」「汐止五股高架道路」）
    let cur = null;
    for (const st of steps) { if (st.along <= along + 5 && st.type !== 'arrive') cur = st; else if (st.along > along + 5) break; }
    return { next, dist, remain, remainDur, off, arrived, say, along, cur };
  }
}

export function fmtDist(m) {
  if (m >= 950) return `${(Math.round(m / 100) / 10).toFixed(m >= 9500 ? 0 : 1)} 公里`;
  if (m >= 100) return `${Math.round(m / 50) * 50} 公尺`;
  return `${Math.max(10, Math.round(m / 10) * 10)} 公尺`;
}

// 導航狀態存起來：車機畫面重新連線（例如熄火再發動）時接著導航
export function saveActive(nav) {
  if (!nav) { localStorage.removeItem(ACTIVE_KEY); return; }
  try { localStorage.setItem(ACTIVE_KEY, JSON.stringify({ destKey: nav.destKey, dest: nav.dest, at: Date.now() })); } catch { /* ignore */ }
}
export function loadActive() {
  try {
    const a = JSON.parse(localStorage.getItem(ACTIVE_KEY) || 'null');
    return a && Date.now() - a.at < 3 * 3600e3 ? a : null;
  } catch { return null; }
}

/**
 * 導航路線的路名 → 本 App 的國道／快速公路名稱（路況資料裡的 road name）
 * 平面國 1 叫「中山高速公路」、汐五高架叫「汐止五股高架道路」→ 用來分高架／平面
 */
export function navRoadFor(step, roads) {
  if (!step || !roads) return null;
  const name = String(step.name || ''), ref = String(step.ref || '');
  const has = (n) => (roads[n] ? n : null);
  const find = (re) => Object.keys(roads).find((n) => re.test(n)) || null;
  if (/汐止五股高架|汐五高架/.test(name)) return find(/汐止五股高架/);
  if (/五股楊梅高架|五楊高架/.test(name)) return find(/五股楊梅高架/);
  if (/中山高速公路/.test(name)) return has('國道1號');
  if (/福爾摩沙高速公路/.test(name)) return has('國道3號');
  if (/蔣渭水高速公路/.test(name)) return has('國道5號');
  if (/機場/.test(name) && /國道2號|^2$/.test(ref)) return has('國道2號');
  const tw = (ref.match(/台\s*(\d+)/) || [])[1];
  if (tw) return has(`台${tw}線`);
  if (/高速公路/.test(name) && /^\d+$/.test(ref)) return has(`國道${ref}號`);
  return null;
}
