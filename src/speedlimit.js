// 路段限速：開放街圖（OpenStreetMap）上道路的 maxspeed 標籤
// - 以約 2 公里見方為一格向 Overpass API 下載該格內「有標限速」的道路（含幾何），快取在記憶體與 localStorage
// - 依目前位置找最近、方向相符的道路；在國道／快速道路上只看快速道路，在平面道路時排除高架快速道路（避免高架下誤判）
// - 找不到資料就不顯示（不猜測限速）
// - 優先用 App 內建的全台限速檔（public/limits，GitHub 每月從開放街圖產生）：不用網路、不靠線上伺服器；
//   內建檔讀不到（例如舊版、檔案還沒產生）才用線上查詢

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

// 內建限速檔：index.json 列出有資料的 0.1 度格子
const LOCAL_CELL = 0.1;
let localIndex; // undefined = 還沒讀；null = 沒有內建檔；{ cells:Set } = 有
const localIndexP = fetch('./limits/index.json')
  .then((r) => (r.ok ? r.json() : null))
  .then((j) => { localIndex = j?.cells ? { ...j, cells: new Set(j.cells) } : null; })
  .catch(() => { localIndex = null; });

export class SpeedLimits {
  constructor() {
    this.local = new Map();      // 內建格子 → ways[]（含外框）
    this.localLoading = new Set();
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
  /** 內建限速檔：回傳這一格的道路；沒有內建檔回傳 undefined（改用線上查詢）；讀取中回傳 null */
  localWays(lat, lon) {
    if (localIndex === undefined) return null;
    if (localIndex === null) return undefined;
    const k = `${Math.floor(lat / LOCAL_CELL)}_${Math.floor(lon / LOCAL_CELL)}`;
    if (!localIndex.cells.has(k)) return [];
    const hit = this.local.get(k);
    if (hit) return hit;
    if (!this.localLoading.has(k)) {
      this.localLoading.add(k);
      fetch(`./limits/${k}.json`).then((r) => (r.ok ? r.json() : [])).catch(() => []).then((ws) => {
        // 每條路先算好外框，查詢時先用外框過濾（一格可能有上千條路）
        for (const w of ws) {
          let a = 90, b = -90, c = 180, d = -180;
          for (const [la, lo] of w.g) { if (la < a) a = la; if (la > b) b = la; if (lo < c) c = lo; if (lo > d) d = lo; }
          w.bb = [a, b, c, d];
        }
        this.local.set(k, ws);
        this.localLoading.delete(k);
        if (this.local.size > 30) this.local.delete(this.local.keys().next().value); // 只留最近 30 格
      });
    }
    return null;
  }

  lookup(loc, onFast) {
    const now = Date.now();
    const lw = this.localWays(loc.lat, loc.lon);
    let ways;
    if (lw === undefined) { this.prefetch(loc.lat, loc.lon); ways = this.cells.get(this.key(loc.lat, loc.lon)); }
    else ways = lw;
    if (!ways) return this.hold(now);
    const kx = 111320 * Math.cos(rad(loc.lat)), ky = 110570;
    const moving = loc.heading != null && loc.speed != null && loc.speed > 3;
    const maxD = 22 + Math.min(Number.isFinite(loc.acc) ? loc.acc : 15, 30) * 0.6;
    let best = null;
    const padLat = 0.0006, padLon = 0.0007; // 約 65 公尺
    for (const w of ways) {
      if (w.bb && (loc.lat < w.bb[0] - padLat || loc.lat > w.bb[1] + padLat || loc.lon < w.bb[2] - padLon || loc.lon > w.bb[3] + padLon)) continue;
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
        // 雙向不同限速（maxspeed:forward／backward）：依行進方向選
        let lim = w.lim;
        if ((w.lf || w.lb) && moving) {
          const fwd = angDiff(loc.heading, bearing(g[i], g[i + 1])) < 90;
          lim = (fwd ? w.lf : w.lb) || w.lim;
        }
        if (!best || score < best.score) best = { score, w, lim };
      }
    }
    if (!best) return this.hold(now);
    this.cur = best.lim; this.curAt = now; this.curWay = best.w.id;
    return this.cur;
  }

  /** 附近（約 40 公尺內）有沒有快速道路／省道等級的路：有的話不套市區預設限速 */
  nearMajor(loc) {
    const lw = this.localWays(loc.lat, loc.lon);
    const ways = lw === undefined ? this.cells.get(this.key(loc.lat, loc.lon)) : lw;
    if (!ways) return false;
    const kx = 111320 * Math.cos(rad(loc.lat)), ky = 110570;
    for (const w of ways) {
      if (!/^(motorway|trunk)/.test(w.hw || '')) continue;
      if (w.bb && (loc.lat < w.bb[0] - 0.0005 || loc.lat > w.bb[1] + 0.0005 || loc.lon < w.bb[2] - 0.0006 || loc.lon > w.bb[3] + 0.0006)) continue;
      const g = w.g;
      for (let i = 0; i < g.length - 1; i++) {
        const ax = (g[i][1] - loc.lon) * kx, ay = (g[i][0] - loc.lat) * ky;
        const dx = (g[i + 1][1] - g[i][1]) * kx, dy = (g[i + 1][0] - g[i][0]) * ky, l2 = dx * dx + dy * dy;
        const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
        if (Math.hypot(ax + t * dx, ay + t * dy) < 40) return true;
      }
    }
    return false;
  }

  // 短暫找不到（路口、訊號飄）時沿用上一個限速 8 秒
  /** 內建限速檔的資料日期（顯示用） */
  get localInfo() { return localIndex ? { date: localIndex.date, ways: localIndex.ways } : null; }
  ready() { return localIndexP; }

  hold(now) {
    if (this.cur != null && now - this.curAt < 8000) return this.cur;
    this.cur = null; this.curWay = null;
    return null;
  }
}
