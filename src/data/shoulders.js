// 國道開放路肩路段及時段（高公局「國道實施開放路肩措施路段及時段一覽表」115.10.05 版）
// - from／to：主線里程（公里，方向無關、from < to）；終點是出口匝道的路段用該交流道的大約里程（approx: true）
// - 時段：w = 平日（週一～週五）、h = 假日（週六、日與國定假日）、d = 每日、f = 週五、fh = 週五及假日、
//         mt = 週一～週四、fs = 週五～週日、sat = 週六；值為 [開始, 結束]（小時，可有小數）
// - car：小型車可不可以走（限大客車的路段對一般小客車一律算不開放）
// 實際開放以現場標誌及號誌為準
const T = (s) => s.split(',').map((r) => r.split('-').map((x) => { const [h, m = 0] = x.split(':').map(Number); return h + m / 60; }));

/* eslint-disable max-len */
export const SHOULDERS = [
  // ── 國 1 南向 ──
  { road: '國道1號', dir: 'S', from: 2.79, to: 5.025, w: T('7-9'), h: T('16-19'), lim: 60, type: 2 },
  { road: '國道1號', dir: 'S', from: 18.2, to: 23.15, d: T('7-12,14-20'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'S', from: 36.22, to: 41.0, approx: true, d: T('6-22'), lim: 80, type: 1 },
  { road: '國道1號', dir: 'S', from: 60.88, to: 62.6, approx: true, d: T('6-13,16-20'), lim: 60 },
  { road: '國道1號', dir: 'S', from: 62.8, to: 64.3, approx: true, d: T('6-13,16-20'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'S', from: 71.72, to: 83.0, approx: true, d: T('6-13'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'S', from: 84.5, to: 86.2, w: T('7-10,16-20'), h: T('7-13'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'S', from: 87.29, to: 91.0, approx: true, w: T('7-10,17-20'), h: T('7-13'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'S', from: 91.59, to: 93.32, w: T('6:30-10,16-20'), h: T('7-13'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'S', from: 97.45, to: 99.0, w: T('16-20'), h: T('7-13'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'S', from: 107.53, to: 109.87, w: T('17-19'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'S', from: 175.005, to: 178.15, h: T('16-19'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'S', from: 196.765, to: 197.695, w: T('16-19'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'S', from: 300.63, to: 302.7, fh: T('16-19'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'S', from: 338.95, to: 341.03, d: T('14-20'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'S', from: 350.25, to: 354.3, d: T('14-20'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'S', from: 363.2, to: 365.85, d: T('7-11,16-19'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'S', from: 368.5, to: 369.52, w: T('7-10,17-19'), lim: 60, type: 1 },
  // ── 國 1 北向 ──
  { road: '國道1號', dir: 'N', from: 1.49, to: 2.33, d: T('17-19'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'N', from: 2.66, to: 4.85, d: T('17-19'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'N', from: 7.3, to: 8.84, w: T('9-12,15-21'), h: T('9-19'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'N', from: 17.5, to: 22.0, d: T('7-12,15-20'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'N', from: 41.3, to: 48.08, approx: true, d: T('6-20'), lim: 100, type: 1 },
  { road: '國道1號', dir: 'N', from: 62.6, to: 64.05, approx: true, w: T('7-10,16-20'), h: T('14-21'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'N', from: 71.45, to: 83.05, w: T('15-20'), h: T('11-22'), lim: 60, type: 2 },
  { road: '國道1號', dir: 'N', from: 87.2, to: 90.5, w: T('16-20'), h: T('11-22'), lim: 60, type: 2 },
  { road: '國道1號', dir: 'N', from: 91.4, to: 93.01, approx: true, w: T('7-10,16-20'), h: T('11-22'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'N', from: 100.73, to: 109.72, w: T('7-9'), h: T('14-20'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'N', from: 161.29, to: 162.18, w: T('7-9'), lim: 60, type: 2 },
  { road: '國道1號', dir: 'N', from: 163.1, to: 164.6, w: T('7-9'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'N', from: 168.91, to: 172.08, d: T('7-9,16-19'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'N', from: 320.7, to: 323.5, w: T('6:30-11'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'N', from: 350.5, to: 353.2, d: T('6:30-13'), lim: 60, type: 1 },
  { road: '國道1號', dir: 'N', from: 368.25, to: 368.4, d: T('16-19'), lim: 50, type: 1 },
  { road: '國道1號', dir: 'N', from: 368.3, to: 368.6, approx: true, d: T('16-19'), lim: 50, type: 1 },
  // ── 國 1 汐止五股高架 ──
  { road: '國道1號汐止五股高架道路', dir: 'S', from: 16.266, to: 19.2, approx: true, w: T('7-10'), lim: 60, type: 1 },
  { road: '國道1號汐止五股高架道路', dir: 'N', from: 19.3, to: 20.52, approx: true, d: T('6-12'), lim: 60, type: 1 },
  { road: '國道1號汐止五股高架道路', dir: 'N', from: 20.8, to: 25.8, d: T('6-12'), lim: 60, type: 1 },
  { road: '國道1號汐止五股高架道路', dir: 'N', from: 26.41, to: 29.95, d: T('6-12'), fh: T('17-19'), lim: 60, type: 1 },
  // ── 國 2（東向＝S 組、西向＝N 組）──
  { road: '國道2號', dir: 'S', from: 9.68, to: 10.915, d: T('14-20'), lim: 60, type: 2 },
  { road: '國道2號', dir: 'S', from: 15.12, to: 17.6, approx: true, w: T('14-20'), lim: 60, type: 1 },
  { road: '國道2號', dir: 'S', from: 19.25, to: 20.3, approx: true, w: T('7-10,16-20'), sat: T('7-12'), lim: 60, type: 1 },
  { road: '國道2號', dir: 'N', from: 6.4, to: 8.25, w: T('7-10,14-20'), h: T('9-19'), lim: 60, type: 2 },
  { road: '國道2號', dir: 'N', from: 17.6, to: 20.3, approx: true, d: T('7-10,15-20'), lim: 60, type: 1 },
  { road: '國道2號', dir: 'N', from: 11.0, to: 14.6, approx: true, w: T('16-20'), lim: 60, type: 1 },
  // ── 國 3 ──
  { road: '國道3號', dir: 'S', from: 11.55, to: 13.6, approx: true, d: T('7-10'), lim: 60, type: 1 },
  { road: '國道3號', dir: 'S', from: 104.442, to: 106.0, approx: true, w: T('7-10,17-19'), lim: 60, type: 1 },
  { road: '國道3號', dir: 'S', from: 381.3, to: 381.95, fs: T('16-18'), lim: 60, type: 1 },
  { road: '國道3號', dir: 'N', from: 0.3, to: 0.71, approx: true, w: T('17-19'), h: T('7-17'), lim: 50 },
  { road: '國道3號', dir: 'N', from: 16.55, to: 17.95, h: T('7-14'), lim: 60, type: 1 },
  { road: '國道3號', dir: 'N', from: 43.05, to: 46.0, w: T('6:30-11,14-20'), h: T('14-22'), lim: 60, type: 1 },
  { road: '國道3號', dir: 'N', from: 63.25, to: 67.65, mt: T('16-19'), fh: T('14-20'), lim: 60, type: 1 },
  { road: '國道3號', dir: 'N', from: 101.55, to: 103.1, w: T('7-10'), lim: 60, type: 1 },
  // ── 國 5、國 10 ──
  { road: '國道5號', dir: 'S', from: 4.89, to: 5.79, h: T('7-17'), lim: 60, type: 2, car: false }, // 限大客車
  { road: '國道10號', dir: 'S', from: 32.58, to: 33.72, h: T('9-13'), lim: 60, type: 2 },
];

/**
 * 實地確認的配置：國 1 南下 18.2K～23.15K（內湖～建國高架出口前）平面段是 2 個主線車道，
 * 偵測器把右側路肩算成第 3 個車道（編號 2）→ 第 3 車道不算一般車道。
 * 路肩只在內湖B～圓山（開放路肩路段）畫出來，汐止～內湖只畫 2 個主線車道
 */
export const SHOULDER_AS_LANE = [
  { road: '國道1號', dir: 'S', from: 18.2, to: 23.15, main: 2 },
];

// 國定假日（陽曆固定日期；農曆春節、端午、中秋等每年不同，暫未列入）
const FIXED_HOLIDAYS = ['01-01', '02-28', '04-04', '04-05', '05-01', '10-10'];
function isHoliday(d) {
  const wd = d.getDay();
  if (wd === 0 || wd === 6) return true;
  const md = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return FIXED_HOLIDAYS.includes(md);
}
const inRanges = (rs, h) => !!rs && rs.some(([a, b]) => h >= a && h < b);

/** 某一筆開放路肩現在有沒有開放（給小型車） */
export function shoulderOpen(e, now = new Date()) {
  if (e.car === false) return false;
  const h = now.getHours() + now.getMinutes() / 60;
  const wd = now.getDay(), hol = isHoliday(now);
  if (inRanges(e.d, h)) return true;
  if (hol ? inRanges(e.h, h) : inRanges(e.w, h)) return true;
  if (wd === 5 && inRanges(e.f, h)) return true;
  if ((wd === 5 || hol) && inRanges(e.fh, h)) return true;
  if (wd >= 1 && wd <= 4 && !hol && inRanges(e.mt, h)) return true;
  if ((wd === 5 || wd === 6 || wd === 0) && inRanges(e.fs, h)) return true;
  if (wd === 6 && inRanges(e.sat, h)) return true;
  return false;
}

/** 目前位置的路肩：{ entry, open } 或 null（不在開放路肩路段） */
export function shoulderAt(road, dir, km, now = new Date()) {
  if (!Number.isFinite(km)) return null;
  const e = SHOULDERS.find((s) => s.road === road && s.dir === dir && km >= s.from - 0.05 && km <= s.to + 0.05);
  return e ? { entry: e, open: shoulderOpen(e, now) } : null;
}

/** 這個位置是不是「偵測器把路肩算成車道」的路段 */
export function shoulderAsLane(road, dir, km) {
  return Number.isFinite(km) ? SHOULDER_AS_LANE.find((s) => s.road === road && s.dir === dir && km >= s.from && km <= s.to) || null : null;
}
