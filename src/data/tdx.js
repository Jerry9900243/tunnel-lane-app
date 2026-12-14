// 交通部 TDX：公路局省道 / 快速公路 VD 車道車速與 CCTV
// 金鑰只存在手機本機（localStorage），不會上傳 GitHub 或任何伺服器。
import { extractPoints, extractCctvs } from './freeway.js';

const AUTH_URL = 'https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token';
const API = 'https://tdx.transportdata.tw/api/basic/v2/Road/Traffic';
const KEY = 'tdx-settings';
const TOKEN_KEY = 'tdx-token';

export function getTdxSettings() {
  try { return { enabled: false, clientId: '', clientSecret: '', ...JSON.parse(localStorage.getItem(KEY) || '{}') }; }
  catch { return { enabled: false, clientId: '', clientSecret: '' }; }
}
export function saveTdxSettings(s) {
  localStorage.setItem(KEY, JSON.stringify(s));
  localStorage.removeItem(TOKEN_KEY);
}

async function getToken(s, force = false) {
  if (!force) {
    try {
      const t = JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null');
      if (t && t.id === s.clientId && t.exp > Date.now() + 60e3) return t.token;
    } catch { /* ignore */ }
  }
  const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: s.clientId.trim(), client_secret: s.clientSecret.trim() });
  const res = await fetch(AUTH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(res.status === 400 || res.status === 401 ? 'TDX 金鑰錯誤（Client Id / Secret 不正確）' : `TDX 登入失敗 HTTP ${res.status}`);
  const j = await res.json();
  localStorage.setItem(TOKEN_KEY, JSON.stringify({ id: s.clientId, token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 }));
  return j.access_token;
}

const cache = new Map();
async function api(path, s, ttlMs) {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < ttlMs) return hit.data;
  let token = await getToken(s);
  let res = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
  if (res.status === 401) {
    token = await getToken(s, true);
    res = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
  }
  if (res.status === 429) throw new Error('TDX 呼叫太頻繁，稍後再試');
  if (!res.ok) throw new Error(`TDX ${path} → HTTP ${res.status}`);
  const data = await res.json();
  cache.set(path, { at: Date.now(), data });
  return data;
}

/** 公路局（省道、快速公路）偵測點與監視器 */
export async function getHighwayRaw(s = getTdxSettings()) {
  if (!s.enabled || !s.clientId || !s.clientSecret) return null;
  // 依序呼叫，避免超過 TDX 每秒次數限制
  const vd = await api('/VD/Highway?$format=JSON', s, 6 * 3600e3);
  const live = await api('/Live/VD/Highway?$format=JSON', s, 50e3);
  let cctv = null;
  try { cctv = await api('/CCTV/Highway?$format=JSON', s, 6 * 3600e3); } catch (e) { console.warn(e); }
  const { points, latest } = extractPoints(vd?.VDs ?? vd, live?.VDLives ?? live, { rampFilter: false });
  // 監視器只留快速公路（台61、62、64、65、66、68、72、74、76、78、82、84、86、88），市區省道的不要
  const EXPRESS = /^(台|快速公路)\s*(61|62|64|65|66|68|72|74|76|78|82|84|86|88)(線|號|甲|乙)?/;
  const cctvs = extractCctvs(cctv?.CCTVs ?? cctv ?? []).filter((c) => EXPRESS.test(c.road.replace(/\s/g, '')));
  return { points, cctvs, latest };
}

/** 設定畫面的「測試連線」 */
export async function testTdx(s) {
  localStorage.removeItem(TOKEN_KEY);
  await getToken(s, true);
  const raw = await getHighwayRaw({ ...s, enabled: true });
  const roads = new Set(raw.points.map((p) => p.road));
  return { points: raw.points.length, roads: roads.size, cctvs: raw.cctvs.length };
}
