// 區間測速（區間平均速率執法）路段
// 以「道路＋方向＋里程」定位，搭配偵測器座標換算 GPS 位置（省道路段需設定 TDX 金鑰才有座標）。
// dir：S = 里程遞增方向（南下/東向），N = 里程遞減方向（北上/西向），B = 雙向
// 資料整理自新聞與警察局公告（2025），可能不完整或有異動，一律以現場標誌為準。
export const SPEED_ZONES = [
  { id: 'n5-hsuehshan', road: '國道5號', name: '雪山隧道', dir: 'B', km: [15.2, 28.1], limit: 90 },
  { id: 't64-zhonghe', road: '台64線', name: '台64 中和段', dir: 'S', km: [21.4, 23.2], limit: 70 },
  { id: 't64-25k', road: '台64線', name: '台64 25K–28K', dir: 'B', km: [25.2, 28.2], limit: 70 },
  { id: 't65-tucheng', road: '台65線', name: '台65 土城段', dir: 'N', km: [4.5, 7.9], limit: 80 },
  { id: 't62-qidu', road: '台62線', name: '台62 七堵段', dir: 'N', km: [6.2, 11.3], limit: 80 },
  { id: 't61-guanyin', road: '台61線', name: '台61 觀音段', dir: 'S', km: [47, 53], limit: 90 },
  { id: 't61-qingshui', road: '台61線', name: '台61 清水段', dir: 'S', km: [148.1, 156.4], limit: 90 },
];

/** 該方向的進入里程與離開里程 */
export function zoneEnds(z, dir) {
  return dir === 'S' ? { entry: z.km[0], exit: z.km[1] } : { entry: z.km[1], exit: z.km[0] };
}
export const zoneApplies = (z, roadName, dir) => z.road === roadName && (z.dir === 'B' || z.dir === dir);
