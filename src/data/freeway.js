// 高公局交通資料庫 (tisvcloud) 即時資料：VD 車輛偵測器 + CCTV
// App（Android/iOS）內：Capacitor 原生 HTTP 直接連高公局，不受 CORS 限制，不需要伺服器。
// 瀏覽器開發時：經 Vite 開發伺服器代理 /freeway。
import { XMLParser } from 'fast-xml-parser';
import { Capacitor } from '@capacitor/core';
import { TUNNELS } from './tunnels.js';

const BASE = Capacitor.isNativePlatform()
  ? 'https://tisvcloud.freeway.gov.tw/history/motc20'
  : '/freeway/history/motc20';
const URLS = {
  vd: `${BASE}/VD.xml`,
  vdLive: `${BASE}/VDLive.xml`,
  cctv: `${BASE}/CCTV.xml`,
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
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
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
const normDir = (d) => (String(d || '').trim().toUpperCase().startsWith('N') ? 'N' : 'S');

function tunnelOf(roadName, km, margin = 0.15) {
  return TUNNELS.find(
    (t) => String(roadName || '').includes(t.road) && km >= t.km[0] - margin && km <= t.km[1] + margin,
  );
}

/** 依隧道/方向彙整各車道速度 */
export async function getLiveData() {
  const [vdDoc, liveDoc, cctvDoc] = await Promise.all([
    fetchXml(URLS.vd, 6 * 3600e3),
    fetchXml(URLS.vdLive, 50e3),
    fetchXml(URLS.cctv, 6 * 3600e3),
  ]);

  // VD 靜態資料：VDID → {tunnel, km, linkDir}
  const vdMeta = new Map();
  for (const vd of arr(vdDoc?.VDList?.VDs?.VD ?? vdDoc?.VDs?.VD)) {
    const km = parseMile(vd.LocationMile);
    const t = tunnelOf(vd.RoadName, km);
    if (!t) continue;
    const linkDir = new Map();
    for (const l of arr(vd.DetectionLinks?.DetectionLink)) linkDir.set(String(l.LinkID), normDir(l.RoadDirection));
    vdMeta.set(String(vd.VDID), { tunnel: t, km, linkDir, dir: vd.RoadDirection ? normDir(vd.RoadDirection) : null });
  }

  const out = emptyResult();
  let latest = null;
  for (const live of arr(liveDoc?.VDLiveList?.VDLives?.VDLive ?? liveDoc?.VDLives?.VDLive)) {
    const meta = vdMeta.get(String(live.VDID));
    if (!meta || String(live.Status) !== '0') continue;
    if (live.DataCollectTime && (!latest || live.DataCollectTime > latest)) latest = live.DataCollectTime;
    for (const lf of arr(live.LinkFlows?.LinkFlow)) {
      const dir = meta.linkDir.get(String(lf.LinkID)) || meta.dir;
      if (!dir) continue;
      const seg = { vdId: String(live.VDID), km: meta.km, lanes: [] };
      for (const lane of arr(lf.Lanes?.Lane)) {
        const id = num(lane.LaneID);
        const speed = num(lane.Speed);
        const occ = num(lane.Occupancy);
        const vol = arr(lane.Vehicles?.Vehicle).reduce((s, v) => s + Math.max(0, num(v.Volume) || 0), 0);
        if (!Number.isFinite(id) || !Number.isFinite(speed) || speed < 0 || speed > 160) continue;
        if (speed === 0 && !(occ > 0)) continue; // 沒車而非停滯
        seg.lanes.push({ laneId: id, speed, occupancy: Number.isFinite(occ) ? occ : null, volume: vol });
      }
      if (seg.lanes.length) out[meta.tunnel.id][dir].segments.push(seg);
    }
  }

  for (const c of arr(cctvDoc?.CCTVList?.CCTVs?.CCTV ?? cctvDoc?.CCTVs?.CCTV)) {
    const km = parseMile(c.LocationMile);
    const t = tunnelOf(c.RoadName, km, 0.4);
    if (!t) continue;
    out[t.id].cctvs.push({
      id: String(c.CCTVID),
      name: `${t.roadShort} ${c.LocationMile || ''} ${c.RoadSection?.Start ? `${c.RoadSection.Start}-${c.RoadSection.End}` : ''}`.trim(),
      km,
      dir: c.RoadDirection ? normDir(c.RoadDirection) : null,
      lat: num(c.PositionLat),
      lon: num(c.PositionLon),
      streamUrl: c.VideoStreamURL || null,
      imageUrl: c.VideoImageURL || null,
    });
  }
  return finalize(out, latest);
}

export function emptyResult() {
  const out = {};
  for (const t of TUNNELS) out[t.id] = { S: { segments: [] }, N: { segments: [] }, cctvs: [] };
  return out;
}

/** 各方向：車道平均速度（流量加權）+ 建議車道 */
export function finalize(out, updatedAt) {
  for (const t of TUNNELS) {
    const entry = out[t.id];
    entry.cctvs.sort((a, b) => a.km - b.km);
    for (const dir of ['S', 'N']) {
      const d = entry[dir];
      d.segments.sort((a, b) => (dir === 'S' ? a.km - b.km : b.km - a.km));
      const acc = new Map();
      for (const seg of d.segments) {
        for (const l of seg.lanes) {
          const a = acc.get(l.laneId) || { w: 0, sum: 0, n: 0, occ: 0 };
          const w = Math.max(1, l.volume || 0);
          a.w += w; a.sum += l.speed * w; a.n += 1; a.occ += l.occupancy || 0;
          acc.set(l.laneId, a);
        }
      }
      d.lanes = [...acc.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([laneId, a]) => ({
          laneId,
          avgSpeed: Math.round(a.sum / a.w),
          avgOccupancy: Math.round(a.occ / a.n),
          samples: a.n,
        }));
      d.recommend = recommend(d.lanes, t);
    }
  }
  return { updatedAt: updatedAt || new Date().toISOString(), tunnels: out };
}

function recommend(lanes, tunnel) {
  if (!lanes.length) return null;
  const count = laneCount(tunnel, lanes);
  if (lanes.length < 2) return { laneId: null, diff: 0, text: `目前只有「${laneName(lanes[0].laneId, count)}」有偵測資料，無法比較` };
  const best = lanes.reduce((a, b) => (b.avgSpeed > a.avgSpeed ? b : a));
  const worst = lanes.reduce((a, b) => (b.avgSpeed < a.avgSpeed ? b : a));
  const diff = best.avgSpeed - worst.avgSpeed;
  if (diff < 5) {
    return { laneId: null, diff, text: '各車道車速差不多，維持目前車道即可' };
  }
  return {
    laneId: best.laneId,
    diff,
    text: `建議走「${laneName(best.laneId, count)}」，比最慢車道快約 ${diff} km/h`,
  };
}

export const laneCount = (tunnel, lanes) => Math.max(tunnel.lanes, ...lanes.map((l) => l.laneId + 1));

// 高公局 VD 的 LaneID 由 0 起算，0 = 最內側（左側/快車道）
export function laneName(id, count) {
  if (count <= 1) return '車道';
  if (id === 0) return '內側車道';
  if (id === count - 1) return '外側車道';
  return count === 3 ? '中線車道' : `第${id + 1}車道`;
}

