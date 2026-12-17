// 高公局 1968 即時路況事件（每分鐘更新）：事故、施工、散落物、故障車…
// 只拿來做「前方事件提醒」與「事件原始資料」清單；阻斷車道代碼（inc_blockage）的每一碼代表哪個車道
// 以「第 1 碼內側路肩、中間依序第 1、2…車道、最後一碼外側路肩」推定，畫在車道動畫上（設定頁的事件原始資料可以對照確認）。
import { XMLParser } from 'fast-xml-parser';
import { Capacitor } from '@capacitor/core';

const ROOT = Capacitor.isNativePlatform() ? 'https://tisvcloud.freeway.gov.tw' : './freeway';
// 高公局歷年放置過的位置，依序嘗試
const CANDIDATES = ['/xml/1min_incident_data_1968.xml', '/history/1min_incident_data_1968.xml'];
const TTL_MS = 55_000;

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', parseTagValue: false, parseAttributeValue: false, htmlEntities: true });

// 方向代碼（由 2020 年真實資料的文字說明比對確認）：1 東向、2 西向、3 南向、4 北向
const DIR = { 1: 'E', 2: 'W', 3: 'S', 4: 'N' };
const DIR_LABEL = { E: '東向', W: '西向', S: '南向', N: '北向' };

let cache = null; // { at, list, url, error }

function collect(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach((n) => collect(n, out)); return; }
  if (node.incidentId != null || node.incidentid != null) { out.push(node); return; }
  for (const v of Object.values(node)) if (v && typeof v === 'object') collect(v, out);
}

export function normalize(a) {
  const fw = String(a.freewayId ?? a.freewayid ?? '').trim();
  const ex = String(a.expresswayId ?? a.expresswayid ?? '').trim();
  const road = fw && fw !== '0' ? `國道${fw}號` : ex && ex !== '0' ? `台${ex}線` : '';
  const dirId = String(a.directionId ?? a.directionid ?? '').trim();
  const dir = DIR[dirId] || null;
  const from = Number(a.from_milepost) / 1000, to = Number(a.to_milepost) / 1000;
  const blockage = String(a.inc_blockage ?? '').trim();
  return {
    id: String(a.incidentId ?? a.incidentid),
    type: String(a.inc_type_name || '').trim(),
    name: String(a.inc_name || '').trim(),
    road, dirId, dir, dirLabel: dir ? DIR_LABEL[dir] : `方向代碼 ${dirId || '?'}`,
    // 這套 App 的方向組：S＝里程遞增（南下／東向）、N＝里程遞減（北上／西向）
    group: dir === 'S' || dir === 'E' ? 'S' : dir === 'N' || dir === 'W' ? 'N' : null,
    fromKm: Number.isFinite(from) ? from : null, toKm: Number.isFinite(to) ? to : null,
    location: String(a.inc_location || '').trim(), interchange: String(a.interchange || '').trim(),
    blockage: /^[0-9]+$/.test(blockage) ? blockage : '',
    blockageRaw: blockage,
    severity: String(a.inc_severity || '').trim(),
    time: String(a.inc_time || '').trim(),
    stepTime: String(a.inc_step_time || '').trim(),
    ended: !!String(a.inc_end_time || '').trim(),
  };
}

/** 是不是要提醒的事件（壅塞本來就有車速資料，不另外提醒；已結束的不算） */
export function isHazard(e) {
  if (e.ended) return false;
  return !/壅塞/.test(e.type + e.name);
}

export async function getIncidents({ force = false } = {}) {
  if (!force && cache && Date.now() - cache.at < TTL_MS) return cache;
  const errors = [];
  for (const path of CANDIDATES) {
    const url = ROOT + path;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) { errors.push(`${path} → HTTP ${res.status}`); continue; }
      const text = await res.text();
      if (!text.trimStart().startsWith('<')) { errors.push(`${path} → 非 XML`); continue; }
      const raw = [];
      collect(parser.parse(text), raw);
      const list = raw.map(normalize).filter((e) => e.road && e.fromKm != null);
      cache = { at: Date.now(), list, url, error: null, fetchedAt: new Date() };
      return cache;
    } catch (e) {
      errors.push(`${path} → ${e?.message || e}`);
    }
  }
  cache = { at: Date.now(), list: cache?.list || [], url: null, error: errors.join('；'), fetchedAt: new Date() };
  return cache;
}

/** 示範資料用的假事件 */
export function demoIncidents() {
  return [
    { id: 'demo-1', type: '交通事故', name: '事故', road: '國道5號', dirId: '3', dir: 'S', dirLabel: '南向', group: 'S', fromKm: 12.3, toKm: 12.3, location: '', interchange: '', blockage: '01000000', blockageRaw: '01000000', severity: '1', time: '', stepTime: '', ended: false, demo: true },
    { id: 'demo-3', type: '施工維護', name: '施工', road: '國道1號', dirId: '3', dir: 'S', dirLabel: '南向', group: 'S', fromKm: 16.0, toKm: 16.4, location: '', interchange: '', blockage: '00100000', blockageRaw: '00100000', severity: '2', time: '', stepTime: '', ended: false, demo: true },
    { id: 'demo-2', type: '施工維護', name: '施工', road: '國道3號', dirId: '3', dir: 'S', dirLabel: '南向', group: 'S', fromKm: 62.3, toKm: 63.7, location: '', interchange: '', blockage: '00000001', blockageRaw: '00000001', severity: '2', time: '', stepTime: '', ended: false, demo: true },
  ];
}
