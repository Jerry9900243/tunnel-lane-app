// 示範模式：無法連到高公局時，產生全台國道的模擬車流（走同一套資料流程）

// 主要國道概略路線（[緯度, 經度, 里程]）
const ROADS = [
  { name: '國道1號', lanes: 3, dirs: ['S', 'N'], path: [[25.128, 121.739, 0], [25.062, 121.585, 15], [25.065, 121.47, 30], [24.99, 121.30, 50], [24.89, 121.18, 70], [24.80, 121.02, 95], [24.55, 120.82, 130], [24.15, 120.65, 180], [23.97, 120.53, 210], [23.48, 120.42, 265], [23.00, 120.25, 325], [22.63, 120.35, 367]] },
  { name: '國道3號', lanes: 3, dirs: ['S', 'N'], path: [[25.10, 121.70, 0], [25.045, 121.61, 12], [24.99, 121.58, 21], [24.98, 121.50, 35], [24.90, 121.33, 55], [24.85, 121.22, 70], [24.70, 120.95, 105], [24.10, 120.75, 190], [23.80, 120.62, 230], [23.50, 120.55, 270], [22.98, 120.40, 350], [22.65, 120.45, 395], [22.47, 120.55, 431]] },
  { name: '國道5號', lanes: 2, dirs: ['S', 'N'], path: [[25.045, 121.62, 0], [25.016, 121.643, 5], [24.983, 121.676, 9.5], [24.937, 121.712, 15], [24.848, 121.795, 28], [24.76, 121.76, 40], [24.67, 121.78, 54]] },
  { name: '國道2號', lanes: 3, dirs: ['E', 'W'], path: [[25.08, 121.23, 0], [25.02, 121.30, 10], [25.00, 121.32, 20]] },
  { name: '國道6號', lanes: 2, dirs: ['E', 'W'], path: [[24.05, 120.70, 0], [24.00, 120.85, 18], [23.97, 120.97, 37]] },
  // 省道 / 快速公路（TDX）
  { name: '台61線', lanes: 2, hw: true, step: 4, dirs: ['S', 'N'], path: [[25.17, 121.40, 0], [25.05, 121.17, 30], [24.85, 120.93, 65], [24.55, 120.70, 105], [24.25, 120.52, 150], [23.95, 120.35, 190]] },
  { name: '台64線', lanes: 2, hw: true, step: 1.5, dirs: ['E', 'W'], path: [[25.15, 121.42, 0], [25.08, 121.47, 8], [25.03, 121.50, 14], [25.00, 121.52, 19]] },
  { name: '台9線', lanes: 1, hw: true, step: 3, dirs: ['S', 'N'], path: [[24.93, 121.53, 20], [24.88, 121.63, 32], [24.80, 121.73, 48], [24.75, 121.75, 60]] },
];

// 示範：汐五高架（跟國1平面重疊，測試高架／平面判斷與手動切換）
{
  const g = ROADS[0].path;
  const p = (km) => [...at(g, km), km];
  ROADS.push({ name: '國道1號汐止五股高架道路', lanes: 3, dirs: ['S', 'N'], path: [p(13), p(15), p(20), p(25), p(30), p(32.7)] });
  ROADS.push({ name: '國道1號五股楊梅高架道路', lanes: 3, dirs: ['S', 'N'], path: [p(32.7), p(40), p(50), p(60), p(70)] });
}

// 壅塞熱點：[道路, 方向組, 起km, 迄km, 各車道基準速度]
const HOT = [
  ['國道5號', 'S', 14.5, 28.5, [38, 52]],
  ['國道5號', 'S', 5.5, 10, [50, 61]],
  ['國道3號', 'N', 11.5, 14, [36, 28, 17]],
  ['國道3號', 'N', 19.5, 23, [55, 44, 31]],
  ['國道1號', 'N', 10, 28, [33, 25, 18]],
  ['國道1號', 'S', 45, 60, [58, 49, 41]],
  ['國道1號', 'S', 170, 185, [45, 38, 22]],
  ['國道3號', 'S', 50, 62, [62, 55, 47]],
  ['台64線', 'W', 6, 15, [28, 41]],
  ['台61線', 'N', 25, 45, [52, 64]],
  ['台9線', 'S', 30, 40, [35]],
];

const wave = (t, seed) => Math.sin(t / 97 + seed) * 6 + Math.sin(t / 23 + seed * 3) * 3;

function at(path, km) {
  for (let i = 1; i < path.length; i++) {
    if (km <= path[i][2] || i === path.length - 1) {
      const [a, b] = [path[i - 1], path[i]];
      const f = Math.max(0, Math.min(1, (km - a[2]) / (b[2] - a[2])));
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    }
  }
  return path[0];
}

// 示範用路段（交流道位置）
export const DEMO_SECTIONS = [
  { road: '國道1號', dir: 'S', from: 10.9, to: 15.0, limit: 100, name: '汐止-東湖', tt: 190, spd: 78 },
  { road: '國道1號', dir: 'S', from: 15.0, to: 17.1, limit: 100, name: '東湖-內湖', tt: 140, spd: 54 },
  { road: '國道1號', dir: 'S', from: 17.1, to: 22.0, limit: 100, name: '內湖-圓山', tt: 610, spd: 29 },
  { road: '國道1號', dir: 'S', from: 22.0, to: 23.6, limit: 100, name: '圓山-台北', tt: 95, spd: 61 },
  { road: '國道1號', dir: 'S', from: 23.6, to: 30.0, limit: 100, name: '台北-五股', tt: 300, spd: 77 },
];

// 示範用門架看板
export const DEMO_CMS = [{ id: 'DEMO-CMS-1', road: '國道1號', dir: 'S', km: 21.5, lat: 25.06, lon: 121.55, lines: ['內湖-圓山 壅塞', '請減速慢行'] }];

export function getDemoRaw({ includeHighway = true } = {}) {
  const t = Date.now() / 1000;
  const points = [];
  const cctvs = [];
  ROADS.forEach((road, ri) => {
    if (road.hw && !includeHighway) return;
    const len = road.path[road.path.length - 1][2];
    road.dirs.forEach((dir, di) => {
      const g = dir === 'N' || dir === 'W' ? 'N' : 'S';
      for (let km = road.path[0][2] + 0.7; km < len; km += road.step || (road.name === '國道5號' ? 1 : 2)) {
        const hot = HOT.find((h) => h[0] === road.name && (h[1] === g || h[1] === dir) && km >= h[2] && km <= h[3]);
        const top = road.hw ? 70 : 92;
        let base = hot ? hot[4] : Array.from({ length: road.lanes }, (_, i) => top - i * 6);
        // 示範：國1 南下 20.7K 交流道前多 2 條出口車道
        if (road.name === '國道1號' && g === 'S' && Math.abs(km - 20.7) < 0.05) base = [...base, 72, 66];
        const [lat, lon] = at(road.path, km);
        const off = g === 'S' ? -0.0008 : 0.0008;
        points.push({
          vdId: `DEMO-${ri}-${dir}-${km.toFixed(1)}`, road: road.name, dir, km: +km.toFixed(1),
          lat: lat + off, lon: lon + off, laneTotal: base.length,
          lanes: base.map((b, laneId) => {
            const speed = Math.max(3, Math.round(b + wave(t, ri * 13 + di * 5 + laneId * 2 + km)));
            return { laneId, speed, occupancy: Math.round(Math.max(2, 60 - speed * 0.6)), volume: 10 + ((Math.round(km) + laneId) % 4) };
          }),
          // 示範：國1 南下 15～25K 路肩開放
          shoulder: road.name === '國道1號' && g === 'S' && km >= 15 && km <= 25 ? { speed: 62, volume: 8 } : null,
        });
      }
      for (let km = road.path[0][2] + 1.5; km < len; km += road.name === '國道5號' ? 3 : 12) {
        const [lat, lon] = at(road.path, km);
        cctvs.push({
          id: `DEMO-CAM-${ri}-${dir}-${km}`, road: road.name,
          name: `${road.name.replace('國道', '國').replace('號', '').replace('線', '')} ${Math.floor(km)}K+${String(Math.round((km % 1) * 1000)).padStart(3, '0')}`,
          km, dir, lat: lat + (g === 'S' ? -0.002 : 0.002), lon, streamUrl: null, imageUrl: null, simulated: true,
        });
      }
    });
  });
  return { points, cctvs };
}
