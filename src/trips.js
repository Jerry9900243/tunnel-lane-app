// 行車紀錄：每趟開完記下時間、距離、平均速度、在國道上塞在哪裡
// - 開始：時速超過 15 km/h 持續 10 秒
// - 結束：停住（< 3 km/h）超過 5 分鐘，或 10 分鐘沒有新位置（熄火、拔手機）→ 下一次打開時補存
// - 塞車：在國道／快速公路上時速 < 30 km/h 超過 1 分鐘，記下路名、方向、里程、塞了多久
// - 全部只存在手機（localStorage「trips」，最多 300 趟）

const KEY = 'trips', ACTIVE = 'trip-active', MAX = 300;
const R = 6371000, rad = (d) => (d * Math.PI) / 180;
function distM(a, b) {
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

export function getTrips() {
  try { return JSON.parse(localStorage.getItem(KEY) || '[]') || []; } catch { return []; }
}
function saveTrip(t) {
  if (!t || t.dist < 1000 || t.moving < 120) return;   // 太短（移車、繞停車場）不記
  const list = getTrips();
  list.unshift({
    start: t.start, end: t.last, dist: Math.round(t.dist), dur: Math.round((t.last - t.start) / 1000), moving: Math.round(t.moving),
    avg: Math.round((t.dist / Math.max(1, t.moving)) * 3.6), max: Math.round(t.max), fw: Math.round(t.fwDist),
    jams: t.jams.slice(0, 20), from: t.from, to: t.to,
  });
  localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
}
export function clearTrips() { localStorage.removeItem(KEY); localStorage.removeItem(ACTIVE); }

export class TripRecorder {
  constructor() {
    this.t = null; this.fast = 0; this.jam = null; this.savedAt = 0;
    // 上一趟沒有正常結束（熄火、App 被關）：10 分鐘沒更新就直接存起來；還在 10 分鐘內就接著記
    try {
      const a = JSON.parse(localStorage.getItem(ACTIVE) || 'null');
      if (a) { if (Date.now() - a.last > 10 * 60e3) { if (a.stopAt) a.last = a.stopAt; saveTrip(a); localStorage.removeItem(ACTIVE); } else this.t = a; }
    } catch { /* ignore */ }
  }

  /** 每筆定位：loc { lat, lon }、kmh 時速、m 目前比對到的國道（{ road:{name,short}, dir, point:{km} }，沒有就 null） */
  feed(loc, kmh, m) {
    const now = Date.now();
    if (!loc || !Number.isFinite(loc.lat) || kmh == null) return;
    const t = this.t;
    if (!t) {
      // 還沒開始：時速 > 15 持續 10 秒才算出發
      if (kmh > 15) { this.fast ||= now; if (now - this.fast >= 10e3) this.t = { start: this.fast, last: now, dist: 0, moving: 0, max: kmh, fwDist: 0, jams: [], from: { lat: +loc.lat.toFixed(4), lon: +loc.lon.toFixed(4) }, to: null, prev: { lat: loc.lat, lon: loc.lon, at: now }, stopAt: 0 }; }
      else this.fast = 0;
      return;
    }
    const dt = Math.min(10, (now - (t.prev?.at || now)) / 1000);
    // 距離：兩筆位置的直線距離（跳太遠＝GPS 亂跳，改用車速估）
    let d = t.prev ? distM(t.prev, loc) : 0;
    const byV = (kmh / 3.6) * dt;
    if (d > byV * 2 + 50) d = byV;
    t.dist += d;
    if (kmh > 3) t.moving += dt;
    if (m) t.fwDist += d;
    t.max = Math.max(t.max, kmh);
    t.last = now;
    t.to = { lat: +loc.lat.toFixed(4), lon: +loc.lon.toFixed(4) };
    t.prev = { lat: loc.lat, lon: loc.lon, at: now };
    // 塞車：國道上 < 30 km/h 超過 1 分鐘；> 40 km/h 才算解除
    const km = m?.point?.km;
    if (m && kmh < 30) {
      if (!this.jam || this.jam.road !== m.road.name) this.jam = { road: m.road.name, short: m.road.short || m.road.name, dir: m.dir, from: km, to: km, at: now };
      else this.jam.to = km;
    } else if (this.jam && (!m || kmh > 40)) {
      const j = this.jam; this.jam = null;
      const sec = (now - j.at) / 1000;
      if (sec >= 60) t.jams.push({ road: j.short, dir: j.dir, from: Number.isFinite(j.from) ? +j.from.toFixed(1) : null, to: Number.isFinite(j.to) ? +j.to.toFixed(1) : null, sec: Math.round(sec), at: j.at });
    }
    // 停住超過 5 分鐘：這趟結束
    if (kmh < 3) { t.stopAt ||= now; if (now - t.stopAt >= 5 * 60e3) { this.finish(); return; } } else t.stopAt = 0;
    if (now - this.savedAt > 30e3) { this.savedAt = now; try { localStorage.setItem(ACTIVE, JSON.stringify(t)); } catch { /* ignore */ } }
  }

  finish() {
    if (!this.t) return;
    if (this.t.stopAt) this.t.last = this.t.stopAt;   // 結束時間＝開始停住的時候
    saveTrip(this.t);
    this.t = null; this.fast = 0; this.jam = null;
    localStorage.removeItem(ACTIVE);
  }
}

// ── 統計（手機 ⚙ 設定頁顯示）──
const WD = ['日', '一', '二', '三', '四', '五', '六'];
const SLOTS = [['清晨', 0, 7], ['早上', 7, 10], ['白天', 10, 16], ['傍晚', 16, 20], ['晚上', 20, 24]];
export function tripStats(list = getTrips()) {
  const agg = (pick) => {
    const m = new Map();
    for (const t of list) {
      const k = pick(new Date(t.start));
      const a = m.get(k) || { n: 0, dist: 0, moving: 0, jam: 0 };
      a.n++; a.dist += t.dist; a.moving += t.moving; a.jam += (t.jams || []).reduce((s, j) => s + j.sec, 0);
      m.set(k, a);
    }
    return m;
  };
  const fin = (a) => (a ? { n: a.n, avg: Math.round((a.dist / Math.max(1, a.moving)) * 3.6), jamMin: Math.round(a.jam / 60 / a.n) } : null);
  const byWd = agg((d) => d.getDay()), bySlot = agg((d) => SLOTS.findIndex(([, a, b]) => d.getHours() >= a && d.getHours() < b));
  // 最常塞的地方（路名＋方向＋每 2 公里一格）
  const spots = new Map();
  for (const t of list) for (const j of t.jams || []) {
    if (!Number.isFinite(j.from)) continue;
    const k = `${j.road}|${j.dir}|${Math.floor(Math.min(j.from, j.to ?? j.from) / 2) * 2}`;
    const s = spots.get(k) || { road: j.road, dir: j.dir, km: Math.floor(Math.min(j.from, j.to ?? j.from) / 2) * 2, n: 0, sec: 0 };
    s.n++; s.sec += j.sec; spots.set(k, s);
  }
  return {
    total: list.length,
    weekday: [1, 2, 3, 4, 5, 6, 0].map((d) => ({ label: `週${WD[d]}`, ...fin(byWd.get(d)) })),
    slots: SLOTS.map(([label, a, b], i) => ({ label: `${label} ${a}–${b} 點`, ...fin(bySlot.get(i)) })),
    spots: [...spots.values()].sort((a, b) => b.sec - a.sec).slice(0, 5),
  };
}
