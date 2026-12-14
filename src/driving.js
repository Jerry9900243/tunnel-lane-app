// 行車模式：定位 → 判斷所在國道/省道與方向 → 前方壅塞時推播建議車道
import { summarize, laneName } from './data/freeway.js';

const MATCH_RADIUS_KM = 0.5;   // 距離偵測點 500m 內才算在這條路上
const AHEAD_KM = 5;            // 看前方幾公里
const TUNNEL_LOOKAHEAD_KM = 8; // 前方幾公里內有「禁止變換車道」隧道就提前提醒
const MIN_SPEED_KMH = 25;      // 車速低於此（且非壅塞路段）不視為在國道上行駛
const MIN_NOTIFY_GAP_MS = 90e3;
const REPEAT_SAME_MS = 8 * 60e3;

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
 * loc: { lat, lon, speed (m/s|null), heading (deg|null) }
 * hist: 上一次的比對結果（用里程變化推方向）
 */
export function matchRoad(roads, loc, hist) {
  let best = null;
  for (const r of Object.values(roads || {})) {
    for (const g of ['S', 'N']) {
      const pts = r.dirs[g];
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        if (!Number.isFinite(p.lat)) continue;
        const d = distKm(loc, p);
        if (d > MATCH_RADIUS_KM) continue;
        // 行進方向與道路方向（此點 → 下一點）比對
        const nb = pts[i + 1] || null, pb = pts[i - 1] || null;
        let roadBrg = null;
        if (nb && Number.isFinite(nb.lat) && distKm(p, nb) < 6) roadBrg = bearing(p, nb);
        else if (pb && Number.isFinite(pb.lat) && distKm(pb, p) < 6) roadBrg = bearing(pb, p);
        let score = d;
        let dirOk = null;
        if (loc.heading != null && loc.speed != null && loc.speed > 3 && roadBrg != null) {
          const diff = angDiff(loc.heading, roadBrg);
          dirOk = diff < 60;
          score += diff < 60 ? 0 : 5; // 反方向大幅扣分
        }
        if (!best || score < best.score) best = { score, road: r, dir: g, idx: i, point: p, dist: d, dirOk };
      }
    }
  }
  if (!best || best.score > MATCH_RADIUS_KM + 0.01) {
    // 沒有 GPS 方向時，用里程變化推斷（同一條路，里程遞增 = S 組）
    if (best && best.dirOk === null && hist?.road === best.road.name && Number.isFinite(hist.km) && Number.isFinite(best.point.km)) {
      const dk = best.point.km - hist.km;
      if (Math.abs(dk) > 0.2) {
        const g = dk > 0 ? 'S' : 'N';
        const pts = best.road.dirs[g];
        const i = nearestIdx(pts, loc);
        if (i >= 0) return { road: best.road, dir: g, idx: i, point: pts[i], dist: distKm(loc, pts[i]), dirKnown: true };
      }
    }
    return best ? { road: best.road, dir: best.dir, idx: best.idx, point: best.point, dist: best.dist, dirKnown: false } : null;
  }
  return { road: best.road, dir: best.dir, idx: best.idx, point: best.point, dist: best.dist, dirKnown: best.dirOk === true };
}

function nearestIdx(pts, loc) {
  let bi = -1, bd = Infinity;
  pts.forEach((p, i) => { if (Number.isFinite(p.lat)) { const d = distKm(loc, p); if (d < bd) { bd = d; bi = i; } } });
  return bd <= MATCH_RADIUS_KM ? bi : -1;
}

/** 前方路況與建議（含前方禁止變換車道隧道） */
export function aheadAdvice(traffic, tunnels, m) {
  const pts = m.road.dirs[m.dir];
  const start = pts[m.idx];
  const segs = [];
  for (let k = m.idx; k < pts.length && Number.isFinite(pts[k].km) && Math.abs(pts[k].km - start.km) <= AHEAD_KM; k++) segs.push(pts[k]);
  if (!segs.length) segs.push(start);
  const hint = m.road.kind === 'highway' ? 1 : 2;
  const sum = summarize(segs, hint);
  const minLane = sum.lanes.length ? Math.min(...sum.lanes.map((l) => l.avgSpeed)) : null;
  const busy = sum.avg != null && (sum.avg < 60 || (minLane != null && minLane < 40));

  // 前方的「禁止變換車道」隧道（例如雪山隧道）
  let tunnel = null;
  if (Number.isFinite(start.km)) {
    for (const t of tunnels) {
      if (!t.noLaneChange || t.road !== m.road.name) continue;
      const entry = m.dir === 'S' ? t.km[0] : t.km[1];
      const dist = m.dir === 'S' ? entry - start.km : start.km - entry;
      if (dist > 0.2 && dist <= TUNNEL_LOOKAHEAD_KM) {
        const d = traffic.tunnels?.[t.id]?.[m.dir];
        if (d?.recommend) tunnel = { t, dist, d };
      }
    }
  }
  return { sum, busy, minLane, tunnel, startKm: start.km, endKm: segs[segs.length - 1].km };
}

/** 決定要不要推播（避免重複轟炸） */
export class Notifier {
  constructor() { this.lastAt = 0; this.lastKey = ''; this.lastKeyAt = 0; }
  decide(m, adv, levelOf) {
    const short = m.road.short;
    const dirLabel = m.road.dirLabel?.[m.dir] || (m.dir === 'S' ? '南下' : '北上');
    let key = null, title = null, body = null;
    if (adv.tunnel) {
      const { t, dist, d } = adv.tunnel;
      if (d.recommend.laneId != null) {
        key = `T|${t.id}|${m.dir}|${d.recommend.laneId}`;
        title = `前方 ${dist.toFixed(1)} 公里 ${t.name}：建議${laneName(d.recommend.laneId, d.laneCount)}`;
        body = `${t.name}內 ${levelOf(d.avg)?.label || ''} 平均 ${d.avg} km/h，比最慢車道快約 ${d.recommend.diff} km/h。隧道內禁止變換車道，請現在先換好。`;
      }
    }
    if (!key && adv.busy && adv.sum.recommend?.laneId != null) {
      const lv = levelOf(adv.sum.avg);
      key = `R|${m.road.name}|${m.dir}|${adv.sum.recommend.laneId}|${lv?.key}`;
      title = `${short} ${dirLabel} 前方${lv?.label || '車多'}：建議${laneName(adv.sum.recommend.laneId, adv.sum.laneCount)}`;
      body = `前方 ${Math.abs(adv.endKm - adv.startKm).toFixed(1)} 公里平均 ${adv.sum.avg} km/h，${laneName(adv.sum.recommend.laneId, adv.sum.laneCount)}比最慢車道快約 ${adv.sum.recommend.diff} km/h。`;
    }
    if (!key) return null;
    const now = Date.now();
    if (now - this.lastAt < MIN_NOTIFY_GAP_MS) return null;
    if (key === this.lastKey && now - this.lastKeyAt < REPEAT_SAME_MS) return null;
    this.lastAt = now; this.lastKey = key; this.lastKeyAt = now;
    return { title, body };
  }
}

/** 是否像在國道上行駛（避免在國道旁的平面道路誤判） */
export function looksDriving(loc, adv) {
  if (loc.speed == null) return true;
  const kmh = loc.speed * 3.6;
  return kmh >= MIN_SPEED_KMH || (adv?.sum?.avg != null && adv.sum.avg < 40 && kmh >= 3);
}
