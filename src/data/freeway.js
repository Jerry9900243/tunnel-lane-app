// 高公局交通資料庫 (tisvcloud) 即時資料：全台國道 VD 車輛偵測器 + CCTV
// App（Android/iOS）內：Capacitor 原生 HTTP 直接連高公局，不受 CORS 限制，不需要伺服器。
// 瀏覽器：經 /freeway 代理（開發時 Vite、網頁版 Cloudflare Pages Function）。
import { XMLParser } from 'fast-xml-parser';
import { Capacitor } from '@capacitor/core';
import { TUNNELS } from './tunnels.js';
import { shoulderAsLane } from './shoulders.js';
import { laneProfileAt } from './laneprofile.js';

const BASE = Capacitor.isNativePlatform()
  ? 'https://tisvcloud.freeway.gov.tw/history/motc20'
  : './freeway/history/motc20';
const URLS = {
  vd: `${BASE}/VD.xml`,
  vdLive: `${BASE}/VDLive.xml`,
  cctv: `${BASE}/CCTV.xml`,
  section: `${BASE}/Section.xml`,
  cms: `${BASE}/CMS.xml`,
  cmsLive: `${BASE}/CMSLive.xml`,
  live: `${BASE}/LiveTraffic.xml`,
};

const parser = new XMLParser({
  ignoreAttributes: true,
  removeNSPrefix: true,
  parseTagValue: false,
  isArray: (name) => ['VD', 'VDLive', 'CCTV', 'DetectionLink', 'LinkFlow', 'Lane', 'Vehicle'].includes(name),
});

const cache = new Map();
async function fetchXml(url, ttlMs) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < ttlMs) return hit.data;
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  const text = await res.text();
  if (!text.trimStart().startsWith('<')) throw new Error(`${url} → 非 XML 回應`);
  const data = parser.parse(text);
  cache.set(url, { at: Date.now(), data });
  return data;
}

/** "15K+200" → 15.2 */
export function parseMile(s) {
  if (s == null) return NaN;
  const m = String(s).match(/(\d+)\s*K\s*\+?\s*(\d+)?/i);
  if (!m) return Number(s);
  return Number(m[1]) + Number(m[2] || 0) / 1000;
}

const num = (v) => (v === undefined || v === null || v === '' ? NaN : Number(v));
const arr = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
const rawDir = (d) => String(d || '').trim().toUpperCase().charAt(0) || null;
/** 方向分兩組：S 組 = 南下/東向（里程遞增），N 組 = 北上/西向（里程遞減） */
export const dirGroup = (d) => (d === 'N' || d === 'W' ? 'N' : 'S');
export const DIR_LABEL = { N: '北上', S: '南下', E: '東向', W: '西向' };
export const roadShort = (name) => {
  const n = String(name || '');
  // 高架道路縮短：國道1號五股楊梅高架道路 → 國1五楊高架、國道1號汐止五股高架道路 → 國1汐五高架
  const m = n.match(/^國道(\d+)號(.+?)高架道路$/);
  if (m) return `國${m[1]}${m[2].replace('五股楊梅', '五楊').replace('汐止五股', '汐五')}高架`;
  return n.replace('國道', '國').replace('號', '').replace(/^台(\d+\S*?)線$/, '台$1');
};

/**
 * 判斷是否為主線偵測器（排除匝道）：
 * 1. 高公局 VDID 形如 VD-N1-S-55.000-M-LOOP，第 5 段 M = 主線；其他字母（匝道/交流道）排除
 * 2. 只有 1 個車道的偵測鏈路視為匝道（國道主線至少 2 車道）
 */
function idSaysMainline(vdId) {
  const m = String(vdId).match(/^VD-[^-]+-[NSEW]-[\d.]+-([A-Z]+)-/i);
  return !m || m[1].toUpperCase() === 'M';
}

/**
 * VD 靜態 + 即時 → 偵測點（高公局 XML 與 TDX JSON 欄位名稱相同，共用）
 * opts.rampFilter：國道排除匝道（單車道鏈路 / 非 M 的 VDID）；省道不排除（很多路段單向只有 1 線）
 */
export function extractPoints(vds, lives, { rampFilter = true } = {}) {
  const vdMeta = new Map();
  for (const vd of arr(vds)) {
    const id = String(vd.VDID);
    if (rampFilter && !idSaysMainline(id)) continue;
    const linkDir = new Map(), linkLanes = new Map();
    for (const l of arr(vd.DetectionLinks?.DetectionLink ?? vd.DetectionLinks)) {
      linkDir.set(String(l.LinkID), rawDir(l.RoadDirection));
      linkLanes.set(String(l.LinkID), `${l.LaneNum ?? '?'}/${l.ActualLaneNum ?? '?'}`);
    }
    vdMeta.set(id, {
      road: String(vd.RoadName || '').trim(),
      km: parseMile(vd.LocationMile),
      lat: num(vd.PositionLat),
      lon: num(vd.PositionLon),
      linkDir, linkLanes,
      dir: rawDir(vd.RoadDirection),
    });
  }
  const points = [];
  let latest = null;
  for (const live of arr(lives)) {
    const meta = vdMeta.get(String(live.VDID));
    if (!meta || String(live.Status) !== '0' || !meta.road) continue;
    if (live.DataCollectTime && (!latest || live.DataCollectTime > latest)) latest = live.DataCollectTime;
    for (const lf of arr(live.LinkFlows?.LinkFlow ?? live.LinkFlows)) {
      const dir = meta.linkDir.get(String(lf.LinkID)) || meta.dir;
      const rawLanes = arr(lf.Lanes?.Lane ?? lf.Lanes);
      if (!dir || !rawLanes.length) continue;
      // 車道種類 LaneType：8 = 路肩、10 = 匝道（不算一般車道）；其餘（一般、快慢車道、輔助車道…）都算
      const typeOf = (lane) => num(lane.LaneType);
      const main = rawLanes.filter((l) => typeOf(l) !== 8 && typeOf(l) !== 10);
      if (rampFilter && main.length < 2) continue; // 國道：單車道 = 匝道
      const lanes = [];
      let shoulder = null;
      for (const lane of rawLanes) {
        const id = num(lane.LaneID);
        const type = typeOf(lane);
        if (type === 10) continue;
        const speed = num(lane.Speed);
        const occ = num(lane.Occupancy);
        const vol = arr(lane.Vehicles?.Vehicle ?? lane.Vehicles).reduce((s, v) => s + Math.max(0, num(v.Volume) || 0), 0);
        if (!Number.isFinite(id) || !Number.isFinite(speed) || speed < 0 || speed > 160) continue;
        if (speed === 0 && !(occ > 0)) continue; // 沒車而非停滯
        // 路肩：這一分鐘有車在跑（≥2 輛）才算「開放中」，另外存，不混進一般車道
        if (type === 8) { if (vol >= 2 && speed > 0) shoulder = { speed, volume: vol }; continue; }
        lanes.push({ laneId: id, speed, occupancy: Number.isFinite(occ) ? occ : null, volume: vol });
      }
      if (!lanes.length) continue;
      // 偵測器的車道編號若含路肩，一般車道數以「非路肩、非匝道」的車道數為準
      const laneTotal = main.length || rawLanes.length;
      const info = `${rawLanes.map((l) => `${l.LaneID}:${l.LaneType ?? '?'}`).join(',')}｜鏈路車道 ${meta.linkLanes.get(String(lf.LinkID)) || '?'}`;
      points.push({ vdId: String(live.VDID), road: meta.road, dir, km: meta.km, lat: meta.lat, lon: meta.lon, laneTotal, lanes, shoulder, info });
    }
  }
  return { points, latest };
}

export function extractCctvs(list) {
  return arr(list).map((c) => {
    const road = String(c.RoadName || '').trim();
    return {
      id: String(c.CCTVID),
      road,
      name: `${roadShort(road)} ${c.LocationMile || ''} ${c.RoadSection?.Start ? `${c.RoadSection.Start}-${c.RoadSection.End}` : ''}`.trim(),
      km: parseMile(c.LocationMile),
      dir: rawDir(c.RoadDirection),
      lat: num(c.PositionLat),
      lon: num(c.PositionLon),
      streamUrl: c.VideoStreamURL || null,
      imageUrl: c.VideoImageURL || null,
    };
  });
}

/** 高公局：全台國道偵測點與監視器 */
export async function getFreewayRaw() {
  const secP = getSections(); // 跟 VD 同時下載（失敗回傳空陣列）
  const cmsP = getCms();
  const [vdDoc, liveDoc, cctvDoc] = await Promise.all([
    fetchXml(URLS.vd, 6 * 3600e3),
    fetchXml(URLS.vdLive, 50e3),
    fetchXml(URLS.cctv, 6 * 3600e3),
  ]);
  const { points, latest } = extractPoints(
    vdDoc?.VDList?.VDs?.VD ?? vdDoc?.VDs?.VD,
    liveDoc?.VDLiveList?.VDLives?.VDLive ?? liveDoc?.VDLives?.VDLive,
  );
  const sections = await secP;
  const cms = await cmsP;
  // 路段即時旅行時間（交流道之間現在要開幾分鐘）：讀不到就算了
  try {
    const live = await getLiveTraffic();
    for (const sct of sections) { const v = sct.id && live.get(sct.id); if (v) Object.assign(sct, v); }
  } catch (e) { console.warn('路段旅行時間讀取失敗', e); }
  return { points, cctvs: extractCctvs(cctvDoc?.CCTVList?.CCTVs?.CCTV ?? cctvDoc?.CCTVs?.CCTV), latest, sections, cms };
}

/**
 * 門架資訊可變標誌（CMS）：位置（CMS.xml）＋目前顯示的文字（CMSLive.xml）
 * 欄位名稱依交通部標準；文字欄位寫法不確定，所以把 Messages 底下所有文字都收集起來
 */
export async function getCms() {
  try {
    const [st, live] = await Promise.all([fetchXml(URLS.cms, 24 * 3600e3), fetchXml(URLS.cmsLive, 50e3)]);
    return extractCms(st?.CMSList?.CMSs?.CMS ?? st?.CMSs?.CMS, live?.CMSLiveList?.CMSLives?.CMSLive ?? live?.CMSLives?.CMSLive);
  } catch (e) {
    console.warn('門架看板讀取失敗', e);
    return [];
  }
}
function textsOf(v, out = []) {
  if (v == null) return out;
  if (typeof v === 'string' || typeof v === 'number') { const t = String(v).trim(); if (t && !/^\d+$/.test(t)) out.push(t); return out; }
  if (Array.isArray(v)) { v.forEach((x) => textsOf(x, out)); return out; }
  if (typeof v === 'object') for (const [k, x] of Object.entries(v)) if (!/ID$|Type$|Status$|Time$|Color|Font|Size|Code/i.test(k)) textsOf(x, out);
  return out;
}
export function extractCms(list, lives) {
  const meta = new Map();
  for (const c of arr(list)) {
    const id = String(c.CMSID || '');
    const road = String(c.RoadName || '').trim();
    const dir = rawDir(c.RoadDirection);
    if (!id || !road || !dir) continue;
    meta.set(id, { id, road, dir: dirGroup(dir), km: parseMile(c.LocationMile), lat: num(c.PositionLat), lon: num(c.PositionLon) });
  }
  const out = [];
  for (const l of arr(lives)) {
    const m = meta.get(String(l.CMSID || ''));
    if (!m || (l.Status != null && String(l.Status) !== '0')) continue;
    // 每則訊息一行（同一則裡的多段文字用空白接起來）
    const msgs = arr(l.Messages?.Message ?? l.Messages).map((x) => textsOf(x).join(' ')).filter(Boolean);
    const lines = [...new Set(msgs.flatMap((t) => t.split(/\r?\n|\s{2,}|\\n/)).map((t) => t.trim()).filter(Boolean))];
    if (lines.length) out.push({ ...m, lines: lines.slice(0, 4) });
  }
  return out;
}

/**
 * 高公局「路段」資料：每個交流道之間的官方速限（SpeedLimit）
 * 讀不到不影響路況（只是限速改用開放街圖資料）
 */
export async function getSections() {
  try {
    const doc = await fetchXml(URLS.section, 24 * 3600e3);
    return extractSections(doc?.SectionList?.Sections?.Section ?? doc?.Sections?.Section);
  } catch (e) {
    console.warn('路段速限讀取失敗', e);
    return [];
  }
}
export function extractSections(list) {
  const out = [];
  for (const s of arr(list)) {
    const road = String(s.RoadName || '').trim();
    const a = parseMile(s.SectionMile?.StartKM), b = parseMile(s.SectionMile?.EndKM);
    const limit = num(s.SpeedLimit);
    const dir = rawDir(s.RoadDirection);
    if (!road || !dir || !Number.isFinite(a) || !Number.isFinite(b) || !(limit >= 30 && limit <= 130)) continue;
    out.push({ id: String(s.SectionID || ''), road, dir: dirGroup(dir), from: Math.min(a, b), to: Math.max(a, b), limit, name: String(s.SectionName || ''), startKm: a, endKm: b });
  }
  return out;
}

// XML 裡找出所有「有 key 欄位」的物件（不同版本的外層標籤名稱不一樣）
function findRecords(node, key, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const x of node) findRecords(x, key, out); return out; }
  if (key in node) { out.push(node); return out; }
  for (const v of Object.values(node)) findRecords(v, key, out);
  return out;
}

/**
 * 路段即時路況（LiveTraffic）：每個路段（交流道之間）目前的旅行時間（秒）與平均車速
 * 回傳 Map(SectionID → { tt: 秒, spd: km/h })
 */
export async function getLiveTraffic() {
  const doc = await fetchXml(URLS.live, 60e3);
  const map = new Map();
  for (const r of findRecords(doc, 'SectionID')) {
    const tt = num(r.TravelTime), spd = num(r.TravelSpeed);
    if (!(tt > 0) && !(spd > 0)) continue;
    map.set(String(r.SectionID), { tt: tt > 0 ? tt : null, spd: spd > 0 ? spd : null, lvl: num(r.CongestionLevelID ?? r.CongestionLevel) });
  }
  return map;
}

/** 官方路段速限：道路名稱、方向相同、里程落在路段內 */
export function sectionLimit(sections, road, dir, km) {
  if (!sections?.length || !Number.isFinite(km)) return null;
  let best = null;
  for (const s of sections) {
    if (s.road !== road || s.dir !== dir || km < s.from - 0.05 || km > s.to + 0.05) continue;
    if (!best || s.to - s.from < best.to - best.from) best = s; // 重疊時取較短（較精細）的路段
  }
  return best;
}

/** 同一道路/方向，同一里程（±50m）的多支偵測器合併成一點 */
function mergePoints(list) {
  const out = [];
  for (const p of list) {
    const prev = out[out.length - 1];
    if (prev && Number.isFinite(p.km) && Math.abs(prev.km - p.km) < 0.05) {
      const byId = new Map(prev.lanes.map((l) => [l.laneId, l]));
      for (const l of p.lanes) {
        const e = byId.get(l.laneId);
        if (!e) { prev.lanes.push({ ...l }); continue; }
        const w1 = Math.max(1, e.volume), w2 = Math.max(1, l.volume);
        e.speed = (e.speed * w1 + l.speed * w2) / (w1 + w2);
        e.volume += l.volume;
      }
      prev.lanes.sort((a, b) => a.laneId - b.laneId);
      prev.laneTotal = Math.max(prev.laneTotal, p.laneTotal);
      if (p.shoulder && !prev.shoulder) prev.shoulder = p.shoulder;
      if (p.info) prev.info = prev.info ? `${prev.info} ＋ ${p.info}` : p.info;
      continue;
    }
    out.push({ ...p, lanes: p.lanes.map((l) => ({ ...l })).sort((a, b) => a.laneId - b.laneId) });
  }
  for (const p of out) p.avg = summarizeLanes([p]).avg;
  return out;
}

/** 有實地車道配置的路段：只有主線車道算一般車道（建議、語音只在主線之間比），其他車道車速另外存 */
function profileMainLanes(p, road, g) {
  const prof = laneProfileAt(road, g, p.km);
  if (!prof) return;
  const nMain = prof.kinds.filter((k) => k === 'M').length;
  if (!(p.laneTotal > nMain)) return;
  p.extra = p.lanes.filter((l) => l.laneId >= nMain);
  p.lanes = p.lanes.filter((l) => l.laneId < nMain);
  p.laneTotal = nMain;
  p.avg = summarizeLanes([p]).avg;
}

/** 實地確認「偵測器把路肩算成車道」的路段：第 main 號車道（由 0 起算）當成路肩，不算一般車道 */
function laneToShoulder(p, road, g) {
  const cfg = shoulderAsLane(road, g, p.km);
  if (!cfg || !(p.laneTotal > cfg.main)) return;
  const sl = p.lanes.find((l) => l.laneId === cfg.main);
  if (sl && sl.speed > 0 && sl.volume >= 1 && !p.shoulder) p.shoulder = { speed: sl.speed, volume: sl.volume };
  p.lanes = p.lanes.filter((l) => l.laneId < cfg.main);
  p.laneTotal = cfg.main;
  p.avg = summarizeLanes([p]).avg;
}

/**
 * 出口／加速車道：交流道附近偵測器的車道數比前後一般路段多（例如平常 4 線，出口前多 2 條往匝道的車道）
 * → 外側多出來的那幾條標成「出口車道」（前方 2 公里內有交流道）、「加速車道」（剛過交流道）或「輔助車道」，
 *   不列入建議，畫面上也畫成往外分岔的車道，避免照建議走外側結果直接下交流道
 * 交流道位置：高公局路段（Section）的起訖里程
 */
function annotateAux(pts, g, secs) {
  const bounds = [...new Set(secs.flatMap((s) => [s.from, s.to]))];
  for (const p of pts) {
    if (!Number.isFinite(p.km) || !(p.laneTotal > 2)) continue;
    const nb = pts.filter((q) => q !== p && Number.isFinite(q.km) && Math.abs(q.km - p.km) <= 2.5 && q.laneTotal > 0).map((q) => q.laneTotal).sort((a, b) => a - b);
    if (nb.length < 2) continue;
    const through = Math.max(2, nb[Math.floor((nb.length - 1) / 2)]);
    const extra = p.laneTotal - through;
    if (extra <= 0 || extra > 3) continue;
    const fwd = (b) => (g === 'S' ? b - p.km : p.km - b); // 交流道在前方幾公里（負 = 已經過）
    const ahead = bounds.map(fwd).filter((d) => d >= -0.05 && d <= 2.2);
    const behind = bounds.map(fwd).filter((d) => d < -0.05 && d >= -1.5);
    p.through = through;
    p.aux = { n: extra, kind: ahead.length ? 'exit' : behind.length ? 'merge' : 'aux' };
  }
}

/** 由偵測點建立：道路（依方向排好行車順序）、隧道彙整、監視器 */
export function buildResult(points, cctvs, updatedAt, sections = [], cms = []) {
  const roads = {};
  for (const p of points) {
    const g = dirGroup(p.dir);
    const r = (roads[p.road] ||= { name: p.road, short: roadShort(p.road), kind: p.road.startsWith('國道') ? 'freeway' : 'highway', dirLabel: {}, dirs: { S: [], N: [] } });
    r.dirLabel[g] = DIR_LABEL[p.dir] || (g === 'S' ? '南下' : '北上');
    r.dirs[g].push(p);
  }
  for (const r of Object.values(roads)) {
    const fin = (x) => (Number.isFinite(x) ? x : 1e9);
    r.dirs.S = mergePoints(r.dirs.S.sort((a, b) => fin(a.km) - fin(b.km)));
    r.dirs.N = mergePoints(r.dirs.N.sort((a, b) => fin(b.km) - fin(a.km)));
    for (const g of ['S', 'N']) for (const p of r.dirs[g]) { laneToShoulder(p, r.name, g); profileMainLanes(p, r.name, g); }
    if (r.kind === 'freeway') for (const g of ['S', 'N']) annotateAux(r.dirs[g], g, sections.filter((x) => x.road === r.name && x.dir === g));
  }

  const tunnels = {};
  for (const t of TUNNELS) {
    const entry = { cctvs: [] };
    for (const g of ['S', 'N']) {
      const segs = (roads[t.road]?.dirs[g] || []).filter((p) => p.km >= t.km[0] - 0.15 && p.km <= t.km[1] + 0.15);
      entry[g] = { segments: segs, ...summarize(segs, t.lanes, t.noLaneChange) };
    }
    entry.cctvs = cctvs
      .filter((c) => c.road.includes(t.road) && c.km >= t.km[0] - 0.4 && c.km <= t.km[1] + 0.4)
      .map((c) => ({ ...c, dir: c.dir ? dirGroup(c.dir) : null }))
      .sort((a, b) => a.km - b.km);
    tunnels[t.id] = entry;
  }
  return { updatedAt: updatedAt || new Date().toISOString(), tunnels, roads, cctvs, sections, cms };
}

/** 多個偵測點 → 各車道流量加權平均 */
export function summarizeLanes(segments) {
  const acc = new Map();
  for (const seg of segments) {
    for (const l of seg.lanes) {
      const a = acc.get(l.laneId) || { w: 0, sum: 0, n: 0, occ: 0 };
      const w = Math.max(1, l.volume || 0);
      a.w += w; a.sum += l.speed * w; a.n += 1; a.occ += l.occupancy || 0;
      acc.set(l.laneId, a);
    }
  }
  const lanes = [...acc.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([laneId, a]) => ({ laneId, avgSpeed: Math.round(a.sum / a.w), avgOccupancy: Math.round(a.occ / a.n), samples: a.n }));
  const avg = lanes.length ? Math.round(lanes.reduce((s, l) => s + l.avgSpeed, 0) / lanes.length) : null;
  return { lanes, avg };
}

/** 車道平均 + 建議車道 */
export function summarize(segments, laneHint = 2, noLaneChange = false) {
  // 車道數：取「目前位置最近 3 個偵測點」車道數的中位數
  // （以前取前方 5 公里內最多的那個 → 交流道附近加速車道、或一支偵測器同時量到兩層道路時，會多算成 5～6 線）
  const near = segments.slice(0, 3).map((s) => s.laneTotal || 0).filter((n) => n > 0).sort((a, b) => a - b);
  // 目前位置是交流道出口／加速車道區：照實際車道數畫，外側幾條標成出口／加速車道（不列入建議）
  const p0 = segments[0];
  const aux = p0?.aux ? { from: p0.through, n: p0.aux.n, kind: p0.aux.kind } : null;
  const hint = aux ? p0.laneTotal : Math.max(laneHint, near.length ? near[Math.floor((near.length - 1) / 2)] : 0);
  const through = aux ? aux.from : hint;
  const all = summarizeLanes(segments);
  const lanes = all.lanes.filter((l) => l.laneId < hint);
  const thruLanes = lanes.filter((l) => l.laneId < through);
  const avgOf = (ls) => (ls.length ? Math.round(ls.reduce((s, l) => s + l.avgSpeed, 0) / ls.length) : null);
  const avg = avgOf(thruLanes) ?? avgOf(lanes) ?? all.avg;

  // 路肩：最近兩個偵測點有車在路肩上跑 → 目前開放（顯示為「路肩」車道；不列入建議）
  const sh = segments.slice(0, 2).map((s) => s.shoulder).find(Boolean) || null;
  return { lanes, avg, laneCount: hint, through, aux, recommend: recommend(thruLanes, through), noLaneChange, shoulder: sh ? Math.round(sh.speed) : null };
}

function recommend(lanes, hint) {
  if (!lanes.length) return null;
  const count = Math.max(hint, ...lanes.map((l) => l.laneId + 1));
  if (count <= 1) return { laneId: null, diff: 0, text: '此路段單向只有 1 個車道' };
  if (lanes.length < 2) return { laneId: null, diff: 0, text: `目前只有「${laneName(lanes[0].laneId, count)}」有偵測資料，無法比較` };
  const best = lanes.reduce((a, b) => (b.avgSpeed > a.avgSpeed ? b : a));
  const worst = lanes.reduce((a, b) => (b.avgSpeed < a.avgSpeed ? b : a));
  const diff = best.avgSpeed - worst.avgSpeed;
  if (diff < 5) return { laneId: null, diff, text: '各車道車速差不多，維持目前車道即可' };
  return { laneId: best.laneId, diff, text: `建議走「${laneName(best.laneId, count)}」，比最慢車道快約 ${diff} km/h` };
}

// 高公局 VD 的 LaneID 由 0 起算，0 = 最內側（左側/快車道）
export function laneName(id, count) {
  if (count <= 1) return '車道';
  if (id === 0) return '內側車道';
  if (id === count - 1) return '外側車道';
  return count === 3 ? '中線車道' : `第${id + 1}車道`;
}
