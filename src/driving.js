// 行車模式：定位 → 判斷所在國道/省道與方向 → 前方壅塞時推播建議車道
import { summarize, laneName } from './data/freeway.js';
import { SPEED_ZONES, zoneEnds, zoneApplies } from './data/speedzones.js';

const MATCH_RADIUS_KM = 0.5;   // 距離偵測點 500m 內才算在這條路上
const AHEAD_KM = 5;            // 看前方幾公里
const TUNNEL_LOOKAHEAD_KM = 8; // 前方幾公里內有「禁止變換車道」隧道就提前提醒
const MIN_SPEED_KMH = 25;      // 車速低於此（且非壅塞路段）不視為在國道上行駛
const MIN_NOTIFY_GAP_MS = 90e3;
const SLOW_LEAD_KM = 0.8;      // 前方車流降速：提前 800 公尺播報
const SLOW_SCAN_KM = 3;        // 往前找降速點的範圍
const SLOW_MIN_DIFF = 8;       // 「明顯」比較順的車道：至少快 8 km/h
const ZONE_LEAD_KM = 0.3;      // 區間測速：進入前 300 公尺播報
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
      if (!(p.avg < 60 || (pMin != null && pMin < 40))) continue;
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
  return { sum, busy, inJam, minLane, tunnel, slow, zone, inZone, curKm, startKm: start.km, endKm: segs[segs.length - 1].km };
}

const fmtDist = (km) => (km >= 1 ? `${km.toFixed(1)} 公里` : `${Math.max(100, Math.round(km * 10) * 100)} 公尺`);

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

    // 3. 前方約 800 公尺車流降速，且有明顯較順的車道 → 提前播報
    if (adv.slow && adv.slow.dist <= SLOW_LEAD_KM + 0.05) {
      const { dist, point, sum } = adv.slow;
      const lane = laneName(sum.recommend.laneId, sum.laneCount);
      const lv = levelOf(sum.avg);
      if (now - this.lastAt >= 30e3 && once(`S|${point.vdId}|${sum.recommend.laneId}`, REPEAT_SAME_MS)) {
        return fire({
          title: `前方 ${fmtDist(dist)} 車流變慢：建議${lane}`,
          body: `前方 ${point.km.toFixed(1)}K 起${lv?.label || '車多'}，平均 ${sum.avg} km/h，${lane}比最慢車道快約 ${sum.recommend.diff} km/h。`,
          speech: `前方${fmtDist(dist)}車流變慢，建議走${lane}`,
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
