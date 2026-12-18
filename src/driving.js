// 行車模式：定位 → 判斷所在國道/省道與方向 → 前方壅塞時推播建議車道
import { summarize, laneName } from './data/freeway.js';
import { SPEED_ZONES, zoneEnds, zoneApplies } from './data/speedzones.js';
import { isHazard } from './data/incidents.js';

const MATCH_RADIUS_KM = 0.5;   // 距離偵測點 500m 內才算在這條路上
const AHEAD_KM = 5;            // 看前方幾公里
const TUNNEL_LOOKAHEAD_KM = 8; // 前方幾公里內有「禁止變換車道」隧道就提前提醒
const MIN_SPEED_KMH = 25;      // 車速低於此（且非壅塞路段）不視為在國道上行駛
const MIN_NOTIFY_GAP_MS = 90e3;
const SLOW_LEAD_KM = 1.0;      // 前方車流降速：提前 1 公里播報
const SLOW_SCAN_KM = 3;        // 往前找降速點的範圍
const SLOW_MIN_DIFF = 8;       // 「明顯」比較順的車道：至少快 8 km/h
const ZONE_LEAD_KM = 0.3;      // 區間測速：進入前 300 公尺播報
const REPEAT_SAME_MS = 8 * 60e3;
const INCIDENT_SCAN_KM = 8;      // 前方幾公里內的事故／施工顯示在畫面上
const INCIDENT_SPEAK_KM = 2.5;   // 前方 2.5 公里內語音提醒（每個事件一次）

const rad = (d) => (d * Math.PI) / 180;
export function distKm(a, b) {
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
function bearing(a, b) {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}
const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

/**
 * 判斷目前位置在哪條路、哪個方向。
 * loc: { lat, lon, speed (m/s|null), heading (deg|null), acc (m|null) }
 * hist: 上一次的比對結果（用里程變化推方向；已在路上時放寬一點避免進出跳動）
 *
 * 用「到道路線（偵測點連線）的垂直距離」判斷，而不是到偵測點的距離：
 * 偵測點常相隔 1 公里以上，舊做法離路 400 公尺也會被當成在路上。
 */
const ON_ROAD_KM = 0.09;       // 基本容許距離 90m
const STAY_EXTRA_KM = 0.06;    // 已在這條路上：多容許 60m（避免進出跳動）
export function matchRoad(roads, loc, hist, onlyRoad = null) {
  let best = null;
  const kx = 111.32 * Math.cos(rad(loc.lat)), ky = 110.57;
  const accKm = Math.min(Number.isFinite(loc.acc) ? loc.acc : 20, 50) / 1000;
  const moving = loc.heading != null && loc.speed != null && loc.speed > 3;
  for (const r of Object.values(roads || {})) {
    if (onlyRoad && r.name !== onlyRoad) continue;
    const maxGap = r.kind === 'highway' ? 6 : 4;
    const stay = hist?.road === r.name ? STAY_EXTRA_KM : 0;
    for (const g of ['S', 'N']) {
      const pts = r.dirs[g];
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        if (!Number.isFinite(a.lat) || !Number.isFinite(b.lat)) continue;
        if (Number.isFinite(a.km) && Number.isFinite(b.km) && Math.abs(a.km - b.km) > maxGap) continue;
        const ax = (a.lon - loc.lon) * kx, ay = (a.lat - loc.lat) * ky;
        const bx = (b.lon - loc.lon) * kx, by = (b.lat - loc.lat) * ky;
        const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
        if (!len2) continue;
        const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
        const d = Math.hypot(ax + t * dx, ay + t * dy);
        // 偵測點之間是直線；只有在「彎道」處實際道路才會偏離直線 → 依轉彎角度給額外空間（弧高 ≈ 長度 × 角度 / 8，最多 150m）
        const segLen = Math.sqrt(len2);
        const brg = bearing(a, b);
        const pa = pts[i - 1], nb = pts[i + 2];
        const turnA = pa && Number.isFinite(pa.lat) ? angDiff(bearing(pa, a), brg) : 0;
        const turnB = nb && Number.isFinite(nb.lat) ? angDiff(brg, bearing(b, nb)) : 0;
        const bend = Math.min(0.15, (segLen * rad(Math.min(90, Math.max(turnA, turnB)))) / 4);
        const allow = ON_ROAD_KM + bend + accKm * 0.5 + stay;
        if (d > allow) continue;
        let score = d / allow, dirOk = null;
        if (moving) {
          const diff = angDiff(loc.heading, brg);
          dirOk = diff < 45;
          if (diff >= 45 && diff <= 135) continue; // 橫越（例如從高架下方的路口穿過）
          if (!dirOk) score += 5;                  // 反方向
        }
        if (!best || score < best.score) {
          const idx = t < 0.5 ? i : i + 1;
          best = { score, road: r, dir: g, idx, point: pts[idx], dist: d, dirOk };
        }
      }
    }
  }
  if (!best) return null;
  if (best.score >= 5) {
    // 沒有 GPS 方向時，用里程變化推斷（同一條路，里程遞增 = S 組）
    if (best.dirOk === null && hist?.road === best.road.name && Number.isFinite(hist.km) && Number.isFinite(best.point.km)) {
      const dk = best.point.km - hist.km;
      if (Math.abs(dk) > 0.2) {
        const g = dk > 0 ? 'S' : 'N';
        const pts = best.road.dirs[g];
        const i = nearestIdx(pts, loc);
        if (i >= 0) return { road: best.road, dir: g, idx: i, point: pts[i], dist: distKm(loc, pts[i]), dirKnown: true };
      }
    }
    return { road: best.road, dir: best.dir, idx: best.idx, point: best.point, dist: best.dist, dirKnown: false };
  }
  if (best.dirOk === null && hist?.road === best.road.name && Number.isFinite(hist.km) && Number.isFinite(best.point.km)) {
    const dk = best.point.km - hist.km;
    if (Math.abs(dk) > 0.2) {
      const g = dk > 0 ? 'S' : 'N';
      if (g !== best.dir) {
        const pts = best.road.dirs[g];
        const i = nearestIdx(pts, loc);
        if (i >= 0) return { road: best.road, dir: g, idx: i, point: pts[i], dist: distKm(loc, pts[i]), dirKnown: true };
      }
      return { road: best.road, dir: best.dir, idx: best.idx, point: best.point, dist: best.dist, dirKnown: true };
    }
  }
  return { road: best.road, dir: best.dir, idx: best.idx, point: best.point, dist: best.dist, dirKnown: best.dirOk === true };
}

/**
 * 高架／平面重疊路段（例如國 1 與五楊高架、汐五高架）：判斷目前在哪一層
 *  1. 兩條路分開的地方（匝道、拉開的路段）GPS 分得出來 → 記住在哪一層
 *  2. 重疊的地方沿用記住的那一層
 *  3. 還不知道時：比對車速（自己的時速跟哪一層偵測器接近，持續 20 秒）、氣壓計高度（Android）
 *  4. 手動切換：鎖定到離開重疊路段為止
 */
const AMBIG_KM = 0.3;
const NEAR_KM = 0.6;
const MANUAL_KM = 1.5;

/**
 * 只在指定道路上比對（導航已經知道在哪條國道）：先用一般比對，找不到再用較寬範圍（600 公尺內），
 * 方向依行進方向跟偵測點連線比
 */
export function matchOnRoad(roads, loc, hist, name) {
  const r = roads?.[name];
  if (!r) return null;
  const m = matchRoad(roads, loc, hist, name);
  if (m) return m;
  let best = null;
  for (const g of ['S', 'N']) {
    const c = nearestOn(r, g, loc, loc.heading != null);
    if (!c || c.dist > NEAR_KM) continue;
    const pts = r.dirs[g], a = pts[Math.max(0, c.idx - 1)], b = pts[Math.min(pts.length - 1, c.idx + 1)];
    const okDir = loc.heading == null || a === b || angDiff(loc.heading, bearing(a, b)) < 90;
    const score = c.dist + (okDir ? 0 : 5);
    if (!best || score < best.score) best = { ...c, score };
  }
  return best && best.score < 5 ? best : null;
}
// 某條路、某方向上離目前位置最近的偵測點連線（不限距離）；回傳跟 matchRoad 一樣的格式
function nearestOn(road, dir, loc, dirKnown) {
  const pts = road?.dirs?.[dir];
  if (!pts?.length) return null;
  const kx = 111.32 * Math.cos(rad(loc.lat)), ky = 110.57;
  let best = null;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (![a.lat, b.lat].every(Number.isFinite)) continue;
    if (Number.isFinite(a.km) && Number.isFinite(b.km) && Math.abs(a.km - b.km) > 4) continue;
    const ax = (a.lon - loc.lon) * kx, ay = (a.lat - loc.lat) * ky;
    const bx = (b.lon - loc.lon) * kx, by = (b.lat - loc.lat) * ky;
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    if (!len2) continue;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (!best || d < best.dist) { const idx = t < 0.5 ? i : i + 1; best = { road, dir, idx, point: pts[idx], dist: d, dirOk: true, dirKnown }; }
  }
  return best;
}
export class LevelTracker {
  constructor() { this.state = new Map(); this.spd = null; this.alts = []; this.pairCache = null; this.odo = 0; this.lastT = 0; this.ref = null; this.baroEv = null; }

  pairs(roads) {
    if (this.pairCache?.roads === roads) return this.pairCache.list;
    const names = Object.keys(roads || {});
    const list = [];
    for (const e of names) {
      if (!/高架/.test(e)) continue;
      const g = names.filter((n) => n !== e && !/高架/.test(n) && e.startsWith(n)).sort((a, b) => b.length - a.length)[0];
      if (g) list.push({ key: `${g}|${e}`, ground: g, elevated: e, label: e.replace(g, '').replace(/道路$/, '') || '高架' });
    }
    this.pairCache = { roads, list };
    return list;
  }

  /** Android 氣壓計換算的相對高度（公尺） */
  noteAlt(alt) {
    const t = Date.now();
    this.alts.push({ t, alt, odo: this.odo });
    while (this.alts.length && t - this.alts[0].t > 180e3) this.alts.shift();
  }

  // 地面高度基準：在平面道路（還沒上國道）或確定在平面國道時，記下氣壓高度
  // 台北盆地很平：之後在重疊段，高度比基準高 14 公尺以上 = 高架；差不到 6 公尺 = 平面
  noteGroundRef() {
    const t = Date.now(), recent = this.alts.filter((a) => t - a.t <= 8e3);
    if (recent.length < 2) return;
    this.ref = { alt: recent.reduce((s, a) => s + a.alt, 0) / recent.length, t, odo: this.odo };
  }
  baroLayer() {
    const t = Date.now();
    // 基準只在 8 公里內有效（之後地形可能變了，例如林口台地）；這時通常早已判斷好，會沿用
    if (!this.ref || t - this.ref.t > 20 * 60e3 || this.odo - this.ref.odo > 8000) return null;
    const recent = this.alts.filter((a) => t - a.t <= 6e3);
    if (recent.length < 2) return null;
    const h = recent.reduce((s, a) => s + a.alt, 0) / recent.length - this.ref.alt;
    return h > 14 ? 'elevated' : h < 6 ? 'ground' : null;
  }

  // 最近 90 秒是否「陡升」：爬上高架匝道約 15～40 公尺、坡度 5～8%；
  // 一般道路上坡（例如林口台地，約 2～3%）雖然也會升高，但坡度小 → 不算
  climb() {
    const t = Date.now(), recent = this.alts.filter((a) => t - a.t <= 90e3);
    if (recent.length < 5) return null;
    const last = recent[recent.length - 1];
    let low = recent[0];
    for (const a of recent) if (a.alt < low.alt) low = a;
    const rise = last.alt - low.alt, dist = last.odo - low.odo;
    if (dist < 80) return null;
    let high = recent[0];
    for (const a of recent) if (a.alt > high.alt) high = a;
    const drop = high.alt - last.alt, dDist = last.odo - high.odo;
    return { rise, grade: rise / dist, drop, dropGrade: dDist >= 80 ? drop / dDist : 0 };
  }

  // ── 習慣：記住你在每個重疊路段（每 2 公里一格）通常走哪一層，分不出來時先猜這層 ──
  // 存在手機（localStorage「layer-habit」）；同一格 10 分鐘內只算一次
  habitKey(pair, dir, km) { return `${pair.key}|${dir}|${Math.floor(km / 2)}`; }
  readHabit() { try { return JSON.parse(localStorage.getItem('layer-habit') || '{}') || {}; } catch { return {}; } }
  learn(pair, dir, km, road) {
    if (!Number.isFinite(km) || typeof localStorage === 'undefined') return;
    const k = this.habitKey(pair, dir, km), now = Date.now();
    this.learnAt ||= new Map();
    if (now - (this.learnAt.get(k) || 0) < 10 * 60e3) return;
    this.learnAt.set(k, now);
    const h = this.readHabit(), e = h[k] || { g: 0, e: 0 };
    if (road === pair.elevated) e.e++; else e.g++;
    // 慢慢淡忘舊習慣（最多記 20 次）
    if (e.g + e.e > 20) { e.g *= 0.9; e.e *= 0.9; }
    h[k] = e;
    try { localStorage.setItem('layer-habit', JSON.stringify(h)); } catch { /* ignore */ }
  }
  habit(pair, dir, km) {
    if (!Number.isFinite(km) || typeof localStorage === 'undefined') return null;
    const h = this.readHabit();
    let g = 0, e = 0;
    for (const d of [-1, 0, 1]) { const x = h[this.habitKey(pair, dir, km + d * 2)]; if (x) { g += x.g * (d ? 0.5 : 1); e += x.e * (d ? 0.5 : 1); } }
    if (g + e < 2) return null;
    if (e / (g + e) >= 0.7) return pair.elevated;
    if (g / (g + e) >= 0.7) return pair.ground;
    return null;
  }

  setManual(pairKey, roadName) { this.state.set(pairKey, { road: roadName, src: 'manual', at: Date.now() }); }

  /** 回傳 { m, info }；info = { pair, ambiguous, layer, src } 或 null */
  /**
   * navRoad：導航路線目前所在的道路（路線服務分得出「中山高速公路」＝平面、「汐止五股高架道路」＝高架）
   * 優先順序：手動切換 ＞ 導航路線 ＞ 自動判斷（位置／氣壓／車速）
   */
  resolve(roads, loc, hist, m, navRoad = null) {
    const kmhNow = loc.speed != null ? loc.speed * 3.6 : null;
    // 里程累計（給氣壓計算坡度、基準有效距離用）
    const tNow = Date.now();
    if (this.lastT && loc.speed != null) this.odo += loc.speed * Math.min(5, (tNow - this.lastT) / 1000);
    this.lastT = tNow;
    // 還沒上任何國道、慢速行駛（市區平面道路）→ 記下地面高度
    if (!m) { if (kmhNow != null && kmhNow < 60) this.noteGroundRef(); return { m, info: null }; }
    // 同一條平面國道可能有好幾段高架（國1：汐五高架、五楊高架）→ 挑離目前位置最近的那段，不是清單第一個
    const cands = this.pairs(roads).filter((p) => p.ground === m.road.name || p.elevated === m.road.name);
    if (!cands.length) return { m, info: null };
    let pair = null, other = null, mo = null, best = Infinity;
    for (const p of cands) {
      const o = m.road.name === p.ground ? p.elevated : p.ground;
      // 另一層用比較寬的範圍找（偵測器連線可能偏離實際道路一兩百公尺，一般比對會找不到）
      const x = matchRoad(roads, loc, hist, o) || nearestOn(roads[o], m.dir, loc, m.dirKnown);
      // 手動選過的那組優先（還在附近時）；其他照距離
      const score = !x ? 1e9 : x.dist - (this.state.get(p.key)?.src === 'manual' && x.dist < MANUAL_KM ? 100 : 0);
      if (!pair || score < best) { pair = p; other = o; mo = x; best = score; }
    }
    const st = this.state.get(pair.key);
    const otherDist = mo && mo.dir === m.dir ? mo.dist : null;
    const near = otherDist != null && otherDist < NEAR_KM;   // 兩層在 600 公尺內（可以手動切換）
    const layerOf = (name) => (name === pair.elevated ? 'elevated' : 'ground');
    const pick = (name, src) => {
      const mm = name === m.road.name ? m : mo;
      return { m: mm, info: { pair, ambiguous: true, near, otherDist, layer: layerOf(name), src } };
    };
    // 手動切換：兩層還在 1.5 公里內就一直有效（偵測器連線跟實際道路有偏差，用 600 公尺太容易被取消）
    const manualNear = otherDist != null && otherDist < MANUAL_KM;
    if (st?.src === 'manual' && manualNear && (st.road === m.road.name || st.road === other)) return pick(st.road, 'manual');
    // 導航路線指定在哪一層
    if (navRoad && (navRoad === pair.ground || navRoad === pair.elevated) && (navRoad === m.road.name || near)) {
      this.state.set(pair.key, { road: navRoad, src: 'nav', at: Date.now() });
      return pick(navRoad, 'nav');
    }
    // 偵測器連線只是粗略路線（跟真實道路可能差一兩百公尺）→ 兩層相距 300 公尺內都算「分不清」
    const ambiguous = !!mo && mo.dir === m.dir && mo.dist < AMBIG_KM && m.dist < AMBIG_KM;
    if (!ambiguous) {
      // 兩層分得開：照 GPS；手動選擇也在這裡解除（已離開重疊段）
      this.state.set(pair.key, { road: m.road.name, src: 'geo', at: Date.now() });
      this.learn(pair, m.dir, m.point?.km, m.road.name);
      this.spd = null;
      if (m.road.name === pair.ground) this.noteGroundRef();
      return { m, info: { pair, ambiguous: false, near, otherDist, layer: layerOf(m.road.name), src: 'geo' } };
    }
    const cand = { [m.road.name]: m, [other]: mo };
    let choice = st?.road, src = st?.src;
    // 氣壓計：陡升（爬上高架匝道）／陡降（下高架匝道）
    if (src !== 'manual') {
      const c = this.climb();
      if (c && c.rise > 12 && c.grade > 0.04 && choice !== pair.elevated && c.rise >= c.drop) { choice = pair.elevated; src = 'baro'; }
      else if (c && c.drop > 12 && c.dropGrade > 0.04 && choice === pair.elevated && c.drop > c.rise) { choice = pair.ground; src = 'baro'; }
    }
    // 氣壓計：跟地面高度基準比（持續 8 秒才改判）
    const bl = this.baroLayer();
    const bRoad = bl === 'elevated' ? pair.elevated : bl === 'ground' ? pair.ground : null;
    if (bRoad) { this.baroEv = this.baroEv?.road === bRoad ? { road: bRoad, n: this.baroEv.n + 1 } : { road: bRoad, n: 1 }; } else this.baroEv = null;
    if (src !== 'manual' && this.baroEv?.n >= 8 && this.baroEv.road !== choice) { choice = this.baroEv.road; src = 'baro'; }
    // 車速比對：自己時速和某一層的偵測器車速差很多、和另一層接近，持續 20 秒就改判
    const v = loc.speed != null ? loc.speed * 3.6 : null;
    const ae = cand[pair.elevated]?.point?.avg, ag = cand[pair.ground]?.point?.avg;
    let ev = null;
    if (v != null && v > 5 && ae != null && ag != null) {
      const de = Math.abs(v - ae), dg = Math.abs(v - ag);
      if (de + 20 < dg) ev = pair.elevated; else if (dg + 20 < de) ev = pair.ground;
    }
    if (ev) { this.spd = this.spd?.road === ev ? { road: ev, n: this.spd.n + 1 } : { road: ev, n: 1 }; } else this.spd = null;
    const need = src === 'nearest' || src === 'geo' ? 5 : 20; // 依據較弱時（只靠位置猜的），車速證據 5 秒就採用
    if (src !== 'manual' && this.spd && this.spd.n >= need && this.spd.road !== choice) { choice = this.spd.road; src = 'speed'; }
    // 還沒有任何判斷：氣壓計（最近 90 秒爬升 12 公尺以上 → 高架）
    if (!choice) {
      const c = this.climb();
      const hb = this.habit(pair, m.dir, m.point?.km);
      if (c && c.rise > 12 && c.grade > 0.04) { choice = pair.elevated; src = 'baro'; }
      else if (this.spd?.n >= 5) { choice = this.spd.road; src = 'speed'; }
      else if (hb) { choice = hb; src = 'habit'; }   // 你平常在這裡走哪一層
      else { choice = m.road.name; src = 'nearest'; }
    }
    if (src !== 'nearest' && src !== 'habit') this.learn(pair, m.dir, m.point?.km, choice);
    this.state.set(pair.key, { road: choice, src, at: Date.now() });
    const chosen = cand[choice] || m;
    return { m: chosen, info: { pair, ambiguous: true, near, otherDist, layer: choice === pair.elevated ? 'elevated' : 'ground', src } };
  }
}

/**
 * 路線鎖定：避免「在路旁 / 高架下方」被誤判在快速道路上
 *  - 連續 3 筆定位都在同一條路上才算上路（約 3 秒）
 *  - 高架 vs 平面道路：GPS 分不出高度。若已判定在快速道路上，但自己車速一直 < 20，
 *    該處偵測器卻顯示 ≥ 55 順暢，持續 25 秒 → 判斷其實在下面的平面道路，先不算在路上，
 *    等車速回到 45 以上、或該處路況也真的變慢，再恢復
 */
export class RoadLock {
  constructor() { this.cand = null; this.count = 0; this.road = null; this.slowSince = 0; this.below = null; }
  // 高架／平面切換（手動或判斷改變）時直接換，不用等 3 筆
  force(name) { this.road = name; this.cand = name; this.count = 3; this.slowSince = 0; this.below = null; }
  update(m, loc, now = Date.now()) {
    if (!m) { this.cand = null; this.count = 0; this.road = null; this.slowSince = 0; return null; }
    const name = m.road.name;
    if (this.road !== name) {
      if (this.cand === name) this.count++; else { this.cand = name; this.count = 1; }
      if (this.count < 3) return null;
      this.road = name; this.slowSince = 0;
    }
    const kmh = loc.speed != null ? loc.speed * 3.6 : null;
    const ptAvg = m.point?.avg;
    if (this.below === name) {
      if ((kmh != null && kmh >= 45) || (ptAvg != null && ptAvg < 40)) this.below = null;
      else return null;
    }
    if (kmh != null && kmh < 20 && ptAvg != null && ptAvg >= 55) {
      if (!this.slowSince) this.slowSince = now;
      if (now - this.slowSince > 25e3) { this.below = name; this.slowSince = 0; return null; }
    } else this.slowSince = 0;
    return m;
  }
}

/**
 * GPS 濾波：
 *  - 精準度差（> 50m，例如地下室只剩網路定位）→ 不採用，地圖不跟著亂跳
 *  - 不合理的跳點（換算時速 > 250）→ 丟掉（連續 3 次才接受，代表真的換地方了）
 *  - 停著不動時的小幅飄移 → 固定在原位
 * 回傳 null = 這筆不用；否則回傳要使用的位置
 */
export class GpsFilter {
  constructor() { this.last = null; this.rejects = 0; this.weakSince = 0; }
  get weak() { return !!this.weakSince && Date.now() - this.weakSince > 3000; }
  push(loc) {
    const now = loc.t || Date.now();
    if (Number.isFinite(loc.acc) && loc.acc > 50) {
      if (!this.weakSince) this.weakSince = now;
      return null;
    }
    this.weakSince = 0;
    const last = this.last;
    if (last) {
      const dt = Math.max(0.5, (now - last.t) / 1000);
      const dm = distKm(last, loc) * 1000;
      if (dm / dt > 70 && ++this.rejects < 3) return null;
      const still = (loc.speed == null || loc.speed < 1) && dm < Math.max(12, (loc.acc || 10) * 0.8);
      if (still) { loc.lat = last.lat; loc.lon = last.lon; loc.speed = 0; loc.heading = last.heading ?? null; }
    }
    this.rejects = 0;
    this.last = { lat: loc.lat, lon: loc.lon, t: now, heading: loc.heading };
    return loc;
  }
}

function nearestIdx(pts, loc) {
  let bi = -1, bd = Infinity;
  pts.forEach((p, i) => { if (Number.isFinite(p.lat)) { const d = distKm(loc, p); if (d < bd) { bd = d; bi = i; } } });
  return bd <= MATCH_RADIUS_KM * 2 ? bi : -1;
}

/** 用 GPS 投影到該方向的偵測點連線上，估算目前里程 */
export function estimateKm(pts, loc) {
  let best = null;
  const kx = 111.32 * Math.cos(rad(loc.lat)), ky = 110.57;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (![a.lat, b.lat, a.km, b.km].every(Number.isFinite) || Math.abs(a.km - b.km) > 6) continue;
    const ax = (a.lon - loc.lon) * kx, ay = (a.lat - loc.lat) * ky;
    const bx = (b.lon - loc.lon) * kx, by = (b.lat - loc.lat) * ky;
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (!best || d < best.d) best = { d, km: a.km + t * (b.km - a.km) };
  }
  return best && best.d <= MATCH_RADIUS_KM ? best.km : null;
}

/** 前方路況與建議（含前方降速點、禁止變換車道隧道、區間測速） */
export function aheadAdvice(traffic, tunnels, m, loc) {
  const pts = m.road.dirs[m.dir];
  const start = pts[m.idx];
  const segs = [];
  for (let k = m.idx; k < pts.length && Number.isFinite(pts[k].km) && Math.abs(pts[k].km - start.km) <= AHEAD_KM; k++) segs.push(pts[k]);
  if (!segs.length) segs.push(start);
  const hint = m.road.kind === 'highway' ? 1 : 2;
  const sum = summarize(segs, hint);
  const minLane = sum.lanes.length ? Math.min(...sum.lanes.map((l) => l.avgSpeed)) : null;
  const busy = sum.avg != null && (sum.avg < 60 || (minLane != null && minLane < 40));
  const curKm = (loc && estimateKm(pts, loc)) ?? start.km;
  const ahead = (km) => (m.dir === 'S' ? km - curKm : curKm - km); // 前方距離（公里）

  // 目前所在（約 1 公里內）是否已在車陣中
  const near = segs.filter((p) => Math.abs(p.km - start.km) <= 1);
  const nearSum = summarize(near.length ? near : [start], hint);
  const nearMin = nearSum.lanes.length ? Math.min(...nearSum.lanes.map((l) => l.avgSpeed)) : null;
  const inJam = nearSum.avg != null && (nearSum.avg < 60 || (nearMin != null && nearMin < 40));

  // 前方降速點：第一個「平均 < 60 或有車道 < 40」且有明顯較順車道的偵測點
  let slow = null;
  if (Number.isFinite(curKm)) {
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k];
      if (!Number.isFinite(p.km) || p.avg == null) continue;
      const d = ahead(p.km);
      if (d <= 0.1 || d > SLOW_SCAN_KM) continue;
      const pMin = p.lanes.length ? Math.min(...p.lanes.map((l) => l.speed)) : null;
      const pMax = p.lanes.length ? Math.max(...p.lanes.map((l) => l.speed)) : null;
      // 變慢：平均 < 60、或有車道 < 40、或「有車道 < 70 且跟最快車道差 12 以上」（例如內線突然降速、其他車道還順）
      const laneGap = pMin != null && pMin < 70 && pMax - pMin >= 12;
      if (!(p.avg < 60 || (pMin != null && pMin < 40) || laneGap)) continue;
      const tail = pts.filter((q) => Number.isFinite(q.km) && ahead(q.km) >= d - 0.01 && ahead(q.km) <= d + 2);
      const s2 = summarize(tail.length ? tail : [p], hint);
      if (s2.recommend?.laneId != null && s2.recommend.diff >= SLOW_MIN_DIFF) slow = { dist: d, point: p, sum: s2 };
      break;
    }
  }

  // 區間測速：即將進入 / 區間內
  let zone = null, inZone = null;
  if (Number.isFinite(curKm)) {
    for (const z of SPEED_ZONES) {
      if (!zoneApplies(z, m.road.name, m.dir)) continue;
      const { entry, exit } = zoneEnds(z, m.dir);
      const dEntry = ahead(entry), dExit = ahead(exit);
      const len = Math.abs(z.km[1] - z.km[0]);
      if (dEntry > 0 && dEntry <= ZONE_LEAD_KM + 0.02) zone = { z, dist: dEntry, len };
      else if (dEntry <= 0 && dExit > 0) inZone = { z, left: dExit, len };
    }
  }

  // 前方的「禁止變換車道」隧道（例如雪山隧道）
  let tunnel = null;
  if (Number.isFinite(start.km)) {
    for (const t of tunnels) {
      if (!t.noLaneChange || t.road !== m.road.name) continue;
      const entry = m.dir === 'S' ? t.km[0] : t.km[1];
      const dist = ahead(entry);
      if (dist > 0.2 && dist <= TUNNEL_LOOKAHEAD_KM) {
        const d = traffic.tunnels?.[t.id]?.[m.dir];
        if (d?.recommend) tunnel = { t, dist, d };
      }
    }
  }
  // 前方事件（事故、施工、散落物、故障車…）：同一條路、同方向，取最近的一個
  let incident = null;
  if (Number.isFinite(curKm)) {
    for (const e of traffic.incidents || []) {
      if (e.road !== m.road.name || e.group !== m.dir || !isHazard(e)) continue;
      const lo = Math.min(e.fromKm, e.toKm ?? e.fromKm), hi = Math.max(e.fromKm, e.toKm ?? e.fromKm);
      const entry = m.dir === 'S' ? lo : hi, exit = m.dir === 'S' ? hi : lo;
      const dEntry = ahead(entry), dExit = ahead(exit);
      let cand = null;
      if (dEntry > 0 && dEntry <= INCIDENT_SCAN_KM) cand = { e, dist: dEntry, inside: false };
      else if (dEntry <= 0 && dExit >= -0.1) cand = { e, dist: 0, inside: true, left: Math.max(0, dExit) };
      if (cand && (!incident || cand.dist < incident.dist)) incident = cand;
    }
  }
  return { sum, busy, inJam, minLane, tunnel, slow, zone, inZone, incident, curKm, startKm: start.km, endKm: segs[segs.length - 1].km };
}

const fmtDist = (km) => (km >= 0.95 ? `${km.toFixed(1)} 公里` : `${Math.max(100, Math.round(km * 10) * 100)} 公尺`);

/** 決定要不要推播（避免重複轟炸） */
export class Notifier {
  constructor() { this.lastAt = 0; this.sent = new Map(); }
  /** 回傳 { title, body, speech } 或 null */
  decide(m, adv, levelOf) {
    const now = Date.now();
    const short = m.road.short;
    const dirLabel = m.road.dirLabel?.[m.dir] || (m.dir === 'S' ? '南下' : '北上');
    const once = (key, ttl) => {
      const at = this.sent.get(key);
      if (at && now - at < ttl) return false;
      this.sent.set(key, now);
      return true;
    };
    const fire = (msg, gap) => {
      if (now - this.lastAt < gap) return null;
      this.lastAt = now;
      return msg;
    };

    // 1. 區間測速（安全相關，不受間隔限制）
    if (adv.zone) {
      const { z, dist, len } = adv.zone;
      if (once(`Z|${z.id}|${m.dir}`, 20 * 60e3)) {
        this.lastAt = now;
        return {
          title: `前方 ${fmtDist(dist)} 區間測速：全長 ${len.toFixed(1)} 公里，限速 ${z.limit}`,
          body: `${z.name}（${short} ${dirLabel}）區間平均速率執法，請保持 ${z.limit} km/h 以下。`,
          speech: `前方${fmtDist(dist)}，區間測速，全長${len.toFixed(1)}公里，限速${z.limit}`,
        };
      }
    }

    // 1b. 前方事故／施工／散落物（安全相關，不受間隔限制；每個事件只提醒一次）
    if (adv.incident && !adv.incident.inside && adv.incident.dist <= INCIDENT_SPEAK_KM) {
      const { e, dist } = adv.incident;
      if (once(`I|${e.id}`, 60 * 60e3)) {
        this.lastAt = now;
        const what = e.name || e.type || '事件';
        const range = e.toKm != null && Math.abs(e.toKm - e.fromKm) > 0.05 ? `${Math.min(e.fromKm, e.toKm).toFixed(1)}–${Math.max(e.fromKm, e.toKm).toFixed(1)}K` : `${e.fromKm.toFixed(1)}K`;
        return {
          kind: 'incident', road: m.road.name, dir: m.dir, km: e.fromKm,
          title: `前方 ${fmtDist(dist)} ${what}，請減速注意`,
          body: `${short} ${dirLabel} ${range}・${e.type || what}${e.location ? `（${e.location}）` : ''}。`,
          speech: `前方${fmtDist(dist)}有${what}，請減速注意`,
        };
      }
    }

    // 2. 前方禁止變換車道隧道（雪隧）
    if (adv.tunnel) {
      const { t, dist, d } = adv.tunnel;
      if (d.recommend.laneId != null) {
        const lane = laneName(d.recommend.laneId, d.laneCount);
        if (now - this.lastAt >= 30e3 && once(`T|${t.id}|${m.dir}|${d.recommend.laneId}`, REPEAT_SAME_MS)) {
          return fire({
            title: `前方 ${fmtDist(dist)} ${t.name}：建議${lane}`,
            body: `${t.name}內 ${levelOf(d.avg)?.label || ''} 平均 ${d.avg} km/h，比最慢車道快約 ${d.recommend.diff} km/h。隧道內禁止變換車道，請現在先換好。`,
            speech: `前方${fmtDist(dist)}${t.name}，隧道內禁止變換車道，建議現在先換到${lane}`,
          }, 30e3);
        }
      }
    }

    // 3. 前方約 1 公里車流降速，且有明顯較順的車道 → 提前播報
    //    說出「最慢車道降到多少」和「建議車道（速度差不多的一起列）大約多快」。
    //    （GPS 分不出目前在哪個車道，所以把各車道情況講清楚讓駕駛自己判斷）
    if (adv.slow && adv.slow.dist <= SLOW_LEAD_KM + 0.05) {
      const { dist, point, sum } = adv.slow;
      const lanes = [...sum.lanes].sort((a, b) => a.avgSpeed - b.avgSpeed);
      const slowest = lanes[0];
      const best = lanes[lanes.length - 1];
      const good = lanes.filter((l) => l.avgSpeed >= best.avgSpeed - 3 && l.avgSpeed >= slowest.avgSpeed + SLOW_MIN_DIFF).sort((a, b) => a.laneId - b.laneId);
      const n = sum.laneCount;
      const slowName = laneName(slowest.laneId, n);
      const goodNames = good.map((l) => laneName(l.laneId, n));
      const goodText = goodNames.length > 1 ? `${goodNames.slice(0, -1).join('、')}或${goodNames[goodNames.length - 1]}` : goodNames[0];
      const goodSpeed = Math.round(good.reduce((a, l) => a + l.avgSpeed, 0) / good.length);
      if (now - this.lastAt >= 30e3 && once(`S|${point.vdId}|${good.map((l) => l.laneId).join('')}`, REPEAT_SAME_MS)) {
        return fire({
          kind: 'slow', road: m.road.name, dir: m.dir, km: point.km,
          title: `前方 ${fmtDist(dist)}：${slowName}降到 ${slowest.avgSpeed}，建議改走${goodText}`,
          body: `前方 ${point.km.toFixed(1)}K 起各車道：${[...sum.lanes].sort((a, b) => a.laneId - b.laneId).map((l) => `${laneName(l.laneId, n)} ${l.avgSpeed}`).join('、')} km/h。`,
          speech: `前方${fmtDist(dist)}，${slowName}降到${slowest.avgSpeed}，建議改走${goodText}，大約${goodSpeed}`,
        }, 30e3);
      }
    }

    // 4. 已經在車陣中：建議較順的車道
    if (adv.inJam && adv.sum.recommend?.laneId != null) {
      const lv0 = levelOf(adv.sum.avg);
      // 平均還算順但有車道很慢 → 說「部分車道慢」
      const lv = lv0?.key === 'smooth' ? { ...lv0, label: '部分車道慢' } : lv0;
      const lane = laneName(adv.sum.recommend.laneId, adv.sum.laneCount);
      if (now - this.lastAt >= MIN_NOTIFY_GAP_MS && once(`R|${m.road.name}|${m.dir}|${adv.sum.recommend.laneId}|${lv?.key}`, REPEAT_SAME_MS)) {
        return fire({
          title: `${short} ${dirLabel} 前方${lv?.label || '車多'}：建議${lane}`,
          body: `前方 ${Math.abs(adv.endKm - adv.startKm).toFixed(1)} 公里平均 ${adv.sum.avg} km/h，${lane}比最慢車道快約 ${adv.sum.recommend.diff} km/h。`,
          speech: `前方${lv?.label || '車多'}，建議走${lane}`,
        }, MIN_NOTIFY_GAP_MS);
      }
    }
    return null;
  }
}

/** 是否像在國道上行駛（避免在國道旁的平面道路誤判） */
export function looksDriving(loc, adv) {
  if (loc.speed == null) return true;
  const kmh = loc.speed * 3.6;
  return kmh >= MIN_SPEED_KMH || (adv?.sum?.avg != null && adv.sum.avg < 40 && kmh >= 3);
}
