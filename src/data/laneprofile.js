// 實地車道配置（依使用者提供的現場街景逐段整理）：偵測器的車道數常把出口、匯入、路肩算進去或漏掉，
// 這些路段改用實際配置畫車道，偵測器只提供車速。
//
// 每一段：from → to（行進方向的里程，北上里程遞減）、lanes（由內側到外側）、lines（車道之間的線，比 lanes 少 1 個）
//   車道：M 主線、X 出口車道（往匝道）、E 匯入車道（匝道上來）、A 縮減車道（前方消失）、B 往國 3 的車道、S 路肩（依開放時段）
//   線：d 一般虛線、D 粗虛線（出口／匯入車道的分隔線）、s 白色實線
//   n3：往國 3 時改用的配置（導航路線往福爾摩沙高速公路時）

const P = (from, to, lanes, lines, extra = {}) => ({ from, to, lanes, lines, ...extra });

export const LANE_PROFILES = [
  {
    road: '國道1號', dir: 'N', // 國 1 北上：三重 → 汐止 → 五堵
    segs: [
      P(27.6, 27.0, 'MMMME', 'dddD'),             // 三重入口匝道匯入（圖 1–2）
      P(27.0, 26.5, 'MMMM', 'ddd'),               // 縮成 4 車道（圖 3）
      P(26.5, 25.7, 'MMMMX', 'dddD'),             // 往台北交流道出口車道（圖 4）
      P(25.7, 25.4, 'MMMMXX', 'dddDd'),           // 第 2 條往台北出口（圖 5）
      P(25.4, 25.0, 'MMMA', 'ddd'),               // 過出口後 4 → 3（圖 6）
      P(25.0, 24.6, 'MMM', 'dd'),
      P(24.6, 24.1, 'MMME', 'ddD'),               // 平面上來的匯入車道（圖 7）
      P(24.1, 23.45, 'MMXX', 'dDd'),              // 右邊 2 條下建國（23B），左側粗虛線（圖 8）
      P(23.45, 23.2, 'MM', 'd'),                  // 23B 出口後剩 2 道（圖 9）
      P(23.2, 22.8, 'MMX', 'dD'),                 // 濱江街出口（23A）（圖 10）
      P(22.8, 22.6, 'MMAE', 'ddD'),               // 4 車道（圖 11）
      P(22.6, 22.5, 'MMAX', 'ddD'),               // 往松江路／大直出口；第 3 車道縮減轉路肩（圖 12）
      P(22.5, 18.2, 'MMS', 'ds'),                 // 2 主線＋路肩（圖 13；開放時段見開放路肩表）
      P(18.2, 17.4, 'MMXS', 'dDs'),               // 2 主線＋內湖出口車道＋路肩（路肩可直接下內湖）
      P(17.4, 16.7, 'MM', 'd'),
      P(16.7, 16.2, 'MMX', 'dD'),                 // 右邊車道下匝道（圖 14）
      P(16.2, 15.3, 'MMBX', 'dDD'),               // 第 3 車道往國 3、最右邊下康寧路（圖 15）
      P(15.3, 14.1, 'MMB', 'ds'),                 // 2 主線＋往國 3 車道（實線分隔）（圖 16）
      P(14.1, 12.6, 'MMXBB', 'ddsd'),             // 左 3（第 3 條下汐止，兩側虛線）＋右 2 往國 3（圖 17）
      P(12.6, 12.4, 'MMX', 'dd', { n3: P(12.6, 12.4, 'BB', 'd') }),     // 分岔（圖 18）：往國 3 時只顯示右邊 2 條
      P(12.4, 11.7, 'MMM', 'dd'),                 // 直行國 1 剩 3 車道（圖 19）
      P(11.7, 11.0, 'MM', 'd'),
      P(11.0, 9.8, 'MMM', 'dd'),                  // 3 車道（圖 20）
      P(9.8, 8.84, 'MM', 'd'),
      P(8.84, 7.4, 'MMS', 'ds'),                  // 2 車道＋路肩（開放路肩：8k+840～五堵）
    ],
  },
];

/**
 * 目前位置的實際車道配置；沒有資料回傳 null
 * @param {{ n3?: boolean }} opt n3 = 往國 3
 */
export function laneProfileAt(road, dir, km, opt = {}) {
  if (!Number.isFinite(km)) return null;
  const p = LANE_PROFILES.find((x) => x.road === road && x.dir === dir);
  if (!p) return null;
  const seg = p.segs.find((s) => km <= Math.max(s.from, s.to) + 0.02 && km > Math.min(s.from, s.to) - 0.02);
  if (!seg) return null;
  const use = opt.n3 && seg.n3 ? seg.n3 : seg;
  return { kinds: [...use.lanes], lines: [...use.lines], seg: use };
}
