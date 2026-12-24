// 公路局省道 / 快速公路 VD 車道車速與 CCTV：交通部公開網址，不用金鑰、不扣 TDX 點數（2026-12 起取代 TDX API，資料與欄位相同）
import { Capacitor } from '@capacitor/core';
import { extractPoints, extractCctvs } from './freeway.js';

// App 內直接連；瀏覽器經 /highway 代理（開發時 Vite、網頁版 Cloudflare Pages Function）
const API = Capacitor.isNativePlatform() || globalThis.LaneNative ? 'https://traffic.transportdata.tw/MOTC/v2/Road/Traffic' : './highway';
const KEY = 'tdx-settings';     // 沿用舊的設定名稱，以前關掉省道的人維持關閉

export function highwayOn() {
  try { return JSON.parse(localStorage.getItem(KEY) || '{}').enabled !== false; } catch { return true; }
}
export function setHighwayOn(on) {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* ignore */ }
  localStorage.setItem(KEY, JSON.stringify({ ...s, enabled: !!on }));
}

const cache = new Map();
async function api(path, ttlMs) {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < ttlMs) return hit.data;
  const res = await fetch(`${API}${path}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`省道資料 HTTP ${res.status}`);
  const data = await res.json();
  cache.set(path, { at: Date.now(), data });
  return data;
}

/** 公路局（省道、快速公路）偵測點與監視器 */
export async function getHighwayRaw() {
  const [vd, live, cctv] = await Promise.all([
    api('/VD/Highway', 6 * 3600e3),
    api('/Live/VD/Highway', 50e3),
    api('/CCTV/Highway', 6 * 3600e3).catch((e) => { console.warn(e); return null; }),
  ]);
  const { points, latest } = extractPoints(vd?.VDs ?? vd, live?.VDLives ?? live, { rampFilter: false });
  // 監視器只留快速公路（台61、62、64、65、66、68、72、74、76、78、82、84、86、88），市區省道的不要
  const EXPRESS = /^(台|快速公路)\s*(61|62|64|65|66|68|72|74|76|78|82|84|86|88)(線|號|甲|乙)?/;
  const cctvs = extractCctvs(cctv?.CCTVs ?? cctv ?? []).filter((c) => EXPRESS.test(c.road.replace(/\s/g, '')));
  return { points, cctvs, latest };
}
