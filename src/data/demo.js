// 示範模式：無法連到高公局時，產生全台國道的模擬車流（走同一套資料流程）
import { buildResult } from './freeway.js';

// 主要國道概略路線（[緯度, 經度, 里程]）
const ROADS = [
  { name: '國道1號', lanes: 3, dirs: ['S', 'N'], path: [[25.128, 121.739, 0], [25.062, 121.585, 15], [25.065, 121.47, 30], [24.99, 121.30, 50], [24.89, 121.18, 70], [24.80, 121.02, 95], [24.55, 120.82, 130], [24.15, 120.65, 180], [23.97, 120.53, 210], [23.48, 120.42, 265], [23.00, 120.25, 325], [22.63, 120.35, 367]] },
  { name: '國道3號', lanes: 3, dirs: ['S', 'N'], path: [[25.10, 121.70, 0], [25.045, 121.61, 12], [24.99, 121.58, 21], [24.98, 121.50, 35], [24.90, 121.33, 55], [24.85, 121.22, 70], [24.70, 120.95, 105], [24.10, 120.75, 190], [23.80, 120.62, 230], [23.50, 120.55, 270], [22.98, 120.40, 350], [22.65, 120.45, 395], [22.47, 120.55, 431]] },
  { name: '國道5號', lanes: 2, dirs: ['S', 'N'], path: [[25.045, 121.62, 0], [25.016, 121.643, 5], [24.983, 121.676, 9.5], [24.937, 121.712, 15], [24.848, 121.795, 28], [24.76, 121.76, 40], [24.67, 121.78, 54]] },
  { name: '國道2號', lanes: 3, dirs: ['E', 'W'], path: [[25.08, 121.23, 0], [25.02, 121.30, 10], [25.00, 121.32, 20]] },
  { name: '國道6號', lanes: 2, dirs: ['E', 'W'], path: [[24.05, 120.70, 0], [24.00, 120.85, 18], [23.97, 120.97, 37]] },
];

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

export function getDemoData() {
  const t = Date.now() / 1000;
  const points = [];
  const cctvs = [];
  ROADS.forEach((road, ri) => {
    const len = road.path[road.path.length - 1][2];
    road.dirs.forEach((dir, di) => {
      const g = dir === 'N' || dir === 'W' ? 'N' : 'S';
      for (let km = 0.7; km < len; km += road.name === '國道5號' ? 1 : 2) {
        const hot = HOT.find((h) => h[0] === road.name && h[1] === g && km >= h[2] && km <= h[3]);
        const base = hot ? hot[4] : Array.from({ length: road.lanes }, (_, i) => 92 - i * 6);
        const [lat, lon] = at(road.path, km);
        const off = g === 'S' ? -0.0008 : 0.0008;
        points.push({
          vdId: `DEMO-${ri}-${dir}-${km.toFixed(1)}`, road: road.name, dir, km: +km.toFixed(1),
          lat: lat + off, lon: lon + off, laneTotal: base.length,
          lanes: base.map((b, laneId) => {
            const speed = Math.max(3, Math.round(b + wave(t, ri * 13 + di * 5 + laneId * 2 + km)));
            return { laneId, speed, occupancy: Math.round(Math.max(2, 60 - speed * 0.6)), volume: 10 + ((Math.round(km) + laneId) % 4) };
          }),
        });
      }
      for (let km = 1.5; km < len; km += road.name === '國道5號' ? 3 : 12) {
        const [lat, lon] = at(road.path, km);
        cctvs.push({
          id: `DEMO-CAM-${ri}-${dir}-${km}`, road: road.name,
          name: `${road.name.replace('國道', '國').replace('號', '')} ${Math.floor(km)}K+${String(Math.round((km % 1) * 1000)).padStart(3, '0')}`,
          km, dir, lat: lat + (g === 'S' ? -0.002 : 0.002), lon, streamUrl: null, imageUrl: null, simulated: true,
        });
      }
    });
  });
  return buildResult(points, cctvs, new Date().toISOString());
}
