import { getFreewayRaw, buildResult } from './freeway.js';
import { getHighwayRaw, getTdxSettings } from './tdx.js';
import { getDemoRaw, DEMO_SECTIONS, DEMO_CMS } from './demo.js';
import { TUNNELS, SPEED_LEVELS, TRIP_TO_YILAN } from './tunnels.js';
import { getIncidents, demoIncidents } from './incidents.js';

export const config = {
  tunnels: TUNNELS,
  levels: SPEED_LEVELS.map(({ min, ...l }) => ({ ...l, min: Number.isFinite(min) ? min : null })),
  tripToYilan: TRIP_TO_YILAN,
};

/**
 * 國道（高公局）＋ 省道/快速公路（TDX，有設定金鑰才抓）。
 * 任一來源失敗不影響另一個；國道失敗時改用示範資料。
 */
export async function getTraffic({ forceDemo = false } = {}) {
  const tdx = getTdxSettings();
  const [fw, hw, inc] = await Promise.allSettled([
    forceDemo ? Promise.reject(new Error('示範模式')) : getFreewayRaw(),
    tdx.enabled ? getHighwayRaw(tdx) : Promise.resolve(null),
    forceDemo ? Promise.resolve(null) : getIncidents(),
  ]);
  const sources = [];
  const errors = [];
  let points = [], cctvs = [], latest = null, sections = [], cms = [];
  let mode = 'live';
  if (fw.status === 'fulfilled') {
    ({ points, cctvs, latest, sections = [], cms = [] } = fw.value);
    sources.push('高公局');
  } else {
    console.warn('國道即時資料失敗，改用示範資料', fw.reason);
    errors.push(`國道：${fw.reason?.message || fw.reason}`);
    const demo = getDemoRaw({ includeHighway: !(hw.status === 'fulfilled' && hw.value) });
    ({ points, cctvs } = demo);
    sections = DEMO_SECTIONS;
    cms = DEMO_CMS;
    mode = 'demo';
  }
  if (hw.status === 'fulfilled' && hw.value) {
    points = points.concat(hw.value.points);
    cctvs = cctvs.concat(hw.value.cctvs);
    if (hw.value.latest && (!latest || hw.value.latest > latest)) latest = hw.value.latest;
    sources.push('公路局');
  } else if (hw.status === 'rejected') {
    console.warn('TDX 省道資料失敗', hw.reason);
    errors.push(`省道：${hw.reason?.message || hw.reason}`);
  }
  // 即時事件（事故、施工、散落物…）：失敗不影響路況；示範模式用假事件
  const incRes = inc.status === 'fulfilled' ? inc.value : null;
  const incidents = mode === 'demo' ? demoIncidents() : incRes?.list || [];
  const incidentStatus = mode === 'demo' ? { demo: true, url: null, error: null, total: incidents.length }
    : { url: incRes?.url || null, error: incRes?.error || (inc.status === 'rejected' ? String(inc.reason?.message || inc.reason) : null), total: incidents.length, fetchedAt: incRes?.fetchedAt || null };
  return { mode, sources, reason: errors.join('；'), tdxError: hw.status === 'rejected' ? hw.reason?.message || String(hw.reason) : null, incidents, incidentStatus, ...buildResult(points, cctvs, latest, sections, cms) };
}
