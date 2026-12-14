// 北部主要隧道設定
// 里程 (km) 與座標為概略值，用於比對高公局 VD / CCTV 資料；可依實際情況微調。
// road: 對應高公局資料 RoadName；lanes: 單向車道數（示範模式用）
// noLaneChange: 隧道內禁止變換車道（需在進隧道前選好車道）

export const SPEED_LEVELS = [
  { min: 60, key: 'smooth', label: '順暢', color: '#22c55e' },
  { min: 40, key: 'slow', label: '慢速', color: '#facc15' },
  { min: 20, key: 'jam', label: '壅塞', color: '#f97316' },
  { min: -Infinity, key: 'parking', label: '停車場', color: '#dc2626' },
];

export const TUNNELS = [
  // ── 國道5號（往宜蘭 = 南下 S）──
  {
    id: 'n5-pengshan', name: '彭山隧道', road: '國道5號', roadShort: '國5',
    km: [1.6, 5.3], lanes: 2, coords: [[25.0402, 121.6262], [25.0155, 121.6425]],
    dirs: { S: '往宜蘭', N: '往台北' },
  },
  {
    id: 'n5-shiding', name: '石碇隧道', road: '國道5號', roadShort: '國5',
    km: [5.6, 8.3], lanes: 2, coords: [[25.0080, 121.6510], [24.9900, 121.6680]],
    dirs: { S: '往宜蘭', N: '往台北' },
  },
  {
    id: 'n5-wutu', name: '烏塗隧道', road: '國道5號', roadShort: '國5',
    km: [9.1, 9.9], lanes: 2, coords: [[24.9830, 121.6760], [24.9775, 121.6830]],
    dirs: { S: '往宜蘭', N: '往台北' },
  },
  {
    id: 'n5-hsuehshan', name: '雪山隧道', road: '國道5號', roadShort: '國5',
    km: [15.2, 28.1], lanes: 2, noLaneChange: true,
    coords: [[24.9255, 121.7180], [24.8990, 121.7440], [24.8700, 121.7720], [24.8480, 121.7950]],
    dirs: { S: '往宜蘭', N: '往台北' },
  },
  // ── 國道3號（北二高）──
  {
    id: 'n3-fude', name: '福德隧道', road: '國道3號', roadShort: '國3',
    km: [12.2, 13.4], lanes: 3, coords: [[25.0420, 121.6050], [25.0330, 121.5990]],
    dirs: { S: '南下', N: '北上' },
  },
  {
    id: 'n3-muzha', name: '木柵隧道', road: '國道3號', roadShort: '國3',
    km: [20.4, 22.3], lanes: 3, coords: [[24.9985, 121.5930], [24.9890, 121.5760]],
    dirs: { S: '南下', N: '北上' },
  },
  {
    id: 'n3-xindian', name: '新店隧道', road: '國道3號', roadShort: '國3',
    km: [28.2, 29.6], lanes: 3, coords: [[24.9730, 121.5420], [24.9700, 121.5280]],
    dirs: { S: '南下', N: '北上' },
  },
  {
    id: 'n3-zhonghe', name: '中和隧道', road: '國道3號', roadShort: '國3',
    km: [34.4, 36.3], lanes: 3, coords: [[24.9830, 121.4990], [24.9800, 121.4800]],
    dirs: { S: '南下', N: '北上' },
  },
];

// 「去宜蘭」行程：國5 南下依序經過的隧道
export const TRIP_TO_YILAN = ['n5-pengshan', 'n5-shiding', 'n5-wutu', 'n5-hsuehshan'];

export function speedLevel(speed) {
  if (speed == null || Number.isNaN(speed)) return null;
  return SPEED_LEVELS.find((l) => speed >= l.min);
}
