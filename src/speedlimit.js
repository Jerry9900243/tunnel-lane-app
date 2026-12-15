// 路段限速：開放街圖（OpenStreetMap）上道路的 maxspeed 標籤
// - 以約 2 公里見方為一格向 Overpass API 下載該格內「有標限速」的道路（含幾何），快取在記憶體與 localStorage
// - 依目前位置找最近、方向相符的道路；在國道／快速道路上只看快速道路，在平面道路時排除高架快速道路（避免高架下誤判）
// - 找不到資料就不顯示（不猜測限速）

const CELL = 0.02;                  // 一格約 2.2 km
const MARGIN = 0.004;               // 每格多抓一圈，避免邊界找不到
// 多個 Overpass 伺服器輪流試（其中一個掛掉／太忙時改用下一個）；上次成功的那台排第一
const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.osm.jp/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
let preferred = null;
const STORE_KEY = 'osm-limit-cells-v1';
const STORE_MAX = 40;               // localStorage 最多存幾格
const RETRY_MS = 60_000;

const rad = (d) => (d * Math.PI) / 180;
const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
function bearing(a, b) {
  const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
  const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) - Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function parseLimit(v) {
  if (!v) return null;
  const m = String(v).match(/^\s*(\d{2,3})\s*(mph)?/i);
  if (!m) return null;
  const n = +m[1];
  if (m[2]) return Math.round(n * 1.609);
  return n >= 10 && n <= 130 ? n : null;
}

export class SpeedLimits {
  constructor() {
    this.cells = new Map();      // key → ways[]
    this.loading = new Map();    // key → promise
    this.failedAt = new Map();
    this.cur = null; this.curAt = 0; this.curWay = null;
    try {
      const saved = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
      for (const [k, ways] of saved) this.cells.set(k, ways);
    } catch { /* ignore */ }
  }

  key(lat, lon) { return `${Math.floor(lat / CELL)}_${Math.floor(lon / CELL)}`; }

  save() {
    try {
      const arr = [...this.cells.entries()].slice(-STORE_MAX);
      localStorage.setItem(STORE_KEY, JSON.stringify(arr));
    } catch { /* 空間不足就算了 */ }
  }

  async loadCell(k) {
    if (this.cells.has(k) || this.loading.has(k)) return;
    if (Date.now() - (this.failedAt.get(k) || 0) < RETRY_MS) return;
    const [ty, tx] = k.split('_').map(Number);
    const s = ty * CELL - MARGIN, w = tx * CELL - MARGIN, n = (ty + 1) * CELL + MARGIN, e = (tx + 1) * CELL + MARGIN;
    const q = `[out:json][timeout:25];way["highway"]["maxspeed"](${s.toFixed(4)},${w.toFixed(4)},${n.toFixed(4)},${e.toFixed(4)});out tags geom;`;
    // 一次只送一個請求（Overpass 每支手機只允許少量同時連線，同時送太多會被拒絕）
    const run = async () => {
      const order = preferred ? [preferred, ...ENDPOINTS.filter((e) => e !== preferred)] : ENDPOINTS;
      const errs = [];
      for (const ep of order) {
        const host = new URL(ep).host.replace(/^overpass\./, '').replace(/^maps\./, '');
        try {
          const r = await fetch(`${ep}?data=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(30000) });
          const text = await r.text();
          // 伺服器出錯時常回 HTML 錯誤頁（例如太忙、資料庫掛了），要確認真的是 JSON 資料
          if (!r.ok || !text.trimStart().startsWith('{')) {
            const why = (text.match(/<strong[^>]*>Error<\/strong>:\s*([^<]{0,60})/i)?.[1] || text.match(/<title>([^<]{0,40})/i)?.[1] || '').trim();
            errs.push(`${host} ${r.ok ? '錯誤頁' : `HTTP ${r.status}`}${why ? `（${why}）` : ''}`);
            continue;
          }
          const j = JSON.parse(text);
          if (j.remark && /error|runtime/i.test(j.remark) && !(j.elements || []).length) { errs.push(`${host} ${j.remark.slice(0, 50)}`); continue; }
          preferred = ep;
          this.lastOk = Date.now(); this.lastError = null;
          const ways = [];
          for (const el of j.elements || []) {
            const t = el.tags || {};
            const lim = parseLimit(t.maxspeed);
            if (!lim || !el.geometry?.length) continue;
            ways.push({
              id: el.id, lim, hw: t.highway, ow: t.oneway === 'yes' || t.oneway === '1' || t.highway === 'motorway',
              mr: t.motorroad === 'yes', br: t.bridge === 'yes' || t.bridge === 'viaduct' || +t.layer > 0,
              g: el.geometry.map((p) => [+p.lat.toFixed(6), +p.lon.toFixed(6)]),
            });
          }
          this.cells.set(k, ways);
          this.save();
          return;
        } catch (e) { errs.push(`${host} ${e?.name === 'TimeoutError' ? '逾時' : e?.name === 'TypeError' ? '連不上' : e?.message || e}`); }
      }
      this.lastError = errs.join('；');
      this.failedAt.set(k, Date.now());
    };
    const p = (this.queue = (this.queue || Promise.resolve()).then(run, run));
    this.loading.set(k, p);
    try { await p; } finally { this.loading.delete(k); }
  }

  /** 預先載入目前位置附近的格子 */
  prefetch(lat, lon) {
    const k = this.key(lat, lon);
    this.loadCell(k);
    // 靠近格子邊緣時，順便載入隔壁格
    const fy = lat / CELL - Math.floor(lat / CELL), fx = lon / CELL - Math.floor(lon / CELL);
    const [ty, tx] = k.split('_').map(Number);
    if (fy < 0.2) this.loadCell(`${ty - 1}_${tx}`); else if (fy > 0.8) this.loadCell(`${ty + 1}_${tx}`);
    if (fx < 0.2) this.loadCell(`${ty}_${tx - 1}`); else if (fx > 0.8) this.loadCell(`${ty}_${tx + 1}`);
  }

  /**
   * 目前路段限速。onFast = 是否已判定在國道／快速道路上
   * 回傳 km/h 或 null（不知道）
   */
  lookup(loc, onFast) {
    this.prefetch(loc.lat, loc.lon);
    const ways = this.cells.get(this.key(loc.lat, loc.lon));
    const now = Date.now();
    if (!ways) return this.hold(now);
    const kx = 111320 * Math.cos(rad(loc.lat)), ky = 110570;
    const moving = loc.heading != null && loc.speed != null && loc.speed > 3;
    const maxD = 22 + Math.min(Number.isFinite(loc.acc) ? loc.acc : 15, 30) * 0.6;
    let best = null;
    for (const w of ways) {
      const fast = w.hw === 'motorway' || w.hw === 'motorway_link' || (w.hw === 'trunk' && (w.mr || w.br));
      if (onFast && !fast && w.hw !== 'trunk') continue;   // 在快速道路上：只看快速道路
      if (!onFast && fast) continue;                       // 在平面道路：不看高架／快速道路
      const g = w.g;
      for (let i = 0; i < g.length - 1; i++) {
        const ax = (g[i][1] - loc.lon) * kx, ay = (g[i][0] - loc.lat) * ky;
        const bx = (g[i + 1][1] - loc.lon) * kx, by = (g[i + 1][0] - loc.lat) * ky;
        const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
        if (!l2) continue;
        const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2));
        const d = Math.hypot(ax + t * dx, ay + t * dy);
        if (d > maxD) continue;
        let score = d;
        if (moving) {
          const diff = angDiff(loc.heading, bearing(g[i], g[i + 1]));
          const along = w.ow ? diff : Math.min(diff, 180 - diff);
          if (along > 40) continue;          // 方向不符（路口橫向的路）
          score += along * 0.3;
        }
        if (w.id === this.curWay) score -= 6; // 已在這條路上：優先維持，避免路口跳來跳去
        if (!best || score < best.score) best = { score, w };
      }
    }
    if (!best) return this.hold(now);
    this.cur = best.w.lim; this.curAt = now; this.curWay = best.w.id;
    return this.cur;
  }

  // 短暫找不到（路口、訊號飄）時沿用上一個限速 8 秒
  hold(now) {
    if (this.cur != null && now - this.curAt < 8000) return this.cur;
    this.cur = null; this.curWay = null;
    return null;
  }
}
