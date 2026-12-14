import { getLiveData } from './freeway.js';
import { getDemoData } from './demo.js';
import { TUNNELS, SPEED_LEVELS, TRIP_TO_YILAN } from './tunnels.js';

export const config = {
  tunnels: TUNNELS,
  levels: SPEED_LEVELS.map(({ min, ...l }) => ({ ...l, min: Number.isFinite(min) ? min : null })),
  tripToYilan: TRIP_TO_YILAN,
};

/** 先抓高公局即時資料，失敗則使用示範資料 */
export async function getTraffic({ forceDemo = false } = {}) {
  if (!forceDemo) {
    try {
      return { mode: 'live', ...(await getLiveData()) };
    } catch (e) {
      console.warn('即時資料失敗，改用示範資料', e);
      return { mode: 'demo', reason: e.message, ...getDemoData() };
    }
  }
  return { mode: 'demo', reason: '示範模式', ...getDemoData() };
}
