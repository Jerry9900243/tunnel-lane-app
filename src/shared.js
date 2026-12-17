// 手機畫面與車機畫面共用：車速等級、車道名稱、區段計算
import { config } from './data/index.js';
import { summarize, dirGroup } from './data/freeway.js';

export const AHEAD_KM = 5;
export function level(speed) {
  if (speed == null) return null;
  return config.levels.find((l) => l.min == null || speed >= l.min);
}
export function laneName(id, count) {
  if (count <= 1) return '車道';
  if (id === 0) return '內側車道';
  if (id === count - 1) return '外側車道';
  return count === 3 ? '中線車道' : `第${id + 1}車道`;
}
export const tunnelById = (id) => config.tunnels.find((t) => t.id === id);
export function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
export const tunnelDirLabel = (t, dir) => t.dirs?.[dir] || (dir === 'S' ? '南下' : '北上');
export const roadDirLabel = (r, dir) => r?.dirLabel?.[dir] || (dir === 'S' ? '南下' : '北上');
export const fmtKm = (km) => (Number.isFinite(km) ? `${Math.floor(km)}K+${String(Math.round((km % 1) * 1000)).padStart(3, '0')}` : '');
export const roadNum = (name) => parseFloat(String(name).replace(/[^\d.]/g, '')) || 999;

// ── 區段（隧道 / 國道前方 N 公里）────────────────────
// spec: { kind:'tunnel', id } 或 { kind:'road', road, dir, vdId }
export function getSection(tr, spec, defaultDir = 'S') {
  if (!tr) return null;
  if (spec.kind === 'tunnel') {
    const t = tunnelById(spec.id);
    const dir = spec.dir || defaultDir;
    const d = tr.tunnels?.[spec.id]?.[dir];
    return {
      title: `${t.roadShort} ${t.name}`,
      openRoad: false,
      scene: { tunnelId: spec.id },
      sub: `${tunnelDirLabel(t, dir)}・${t.km[0]}K–${t.km[1]}K（約 ${(t.km[1] - t.km[0]).toFixed(1)} 公里）・各車道平均車速`,
      noLaneChange: !!t.noLaneChange,
      segments: d?.segments || [],
      sum: d || { lanes: [], laneCount: t.lanes, recommend: null },
      cams: tr.tunnels?.[spec.id]?.cctvs || [],
    };
  }
  const r = tr.roads?.[spec.road];
  const pts = r?.dirs?.[spec.dir] || [];
  let i = pts.findIndex((p) => p.vdId === spec.vdId);
  if (i < 0 && spec.km != null && pts.length) i = pts.reduce((b, p, k) => (Math.abs(p.km - spec.km) < Math.abs(pts[b].km - spec.km) ? k : b), 0);
  if (i < 0) return null;
  const start = pts[i];
  const segments = [];
  if (!Number.isFinite(start.km)) segments.push(start);
  else for (let k = i; k < pts.length && Number.isFinite(pts[k].km) && Math.abs(pts[k].km - start.km) <= AHEAD_KM; k++) segments.push(pts[k]);
  const end = segments[segments.length - 1];
  const lo = Math.min(start.km, end.km) - 0.5, hi = Math.max(start.km, end.km) + 0.5;
  const t = config.tunnels.find((x) => x.road === spec.road && start.km >= x.km[0] - 1 && start.km <= x.km[1]);
  return {
    title: `${r.short} ${roadDirLabel(r, spec.dir)} ${fmtKm(start.km)}`,
    openRoad: !t,
    scene: t ? { tunnelId: t.id } : { road: spec.road, km: Number.isFinite(start.km) ? Math.round(start.km) : 0, dir: spec.dir },
    sub: segments.length > 1 ? `前方 ${Math.abs(end.km - start.km).toFixed(1)} 公里（至 ${end.km.toFixed(1)}K）各車道平均車速` : '此偵測點各車道車速',
    noLaneChange: !!t?.noLaneChange,
    segments,
    sum: summarize(segments, r.kind === 'highway' ? 1 : 2, !!t?.noLaneChange),
    cams: (tr.cctvs || []).filter((c) => c.road === spec.road && c.km >= lo && c.km <= hi && (!c.dir || dirGroup(c.dir) === spec.dir)).sort((a, b) => a.km - b.km),
  };
}


// iPhone Safari：語音預設會把 Apple Music／YouTube 等音樂「暫停」而且唸完不會恢復。
// 把網頁的音訊類型設成「短暫提示音」（transient）：語音疊在音樂上、音樂只會被壓低，不會被停掉（iOS 17 以上）
export function mixWithMusic() {
  try { if (navigator.audioSession && navigator.audioSession.type !== 'transient') navigator.audioSession.type = 'transient'; } catch { /* 不支援就照舊 */ }
}
