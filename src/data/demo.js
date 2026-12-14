// 示範模式：無法連到高公局時，產生隨時間變動的模擬車流
import { TUNNELS } from './tunnels.js';
import { emptyResult, finalize } from './freeway.js';

// 每條隧道每個方向的「基準狀況」：各車道基準速度
const PROFILE = {
  'n5-hsuehshan': { S: [38, 52], N: [72, 76] }, // 往宜蘭塞、內側較慢
  'n5-wutu': { S: [55, 63], N: [80, 82] },
  'n5-shiding': { S: [48, 61], N: [84, 79] },
  'n5-pengshan': { S: [66, 58], N: [88, 85] },
  'n3-fude': { S: [74, 70, 61], N: [36, 28, 17] },
  'n3-muzha': { S: [86, 80, 72], N: [55, 44, 31] },
  'n3-xindian': { S: [90, 87, 79], N: [64, 58, 49] },
  'n3-zhonghe': { S: [83, 78, 66], N: [80, 75, 62] },
};

const wave = (t, seed) => Math.sin(t / 97 + seed) * 6 + Math.sin(t / 23 + seed * 3) * 3;

function lerp(coords, f) {
  const n = coords.length - 1;
  const x = Math.min(n - 1e-9, Math.max(0, f * n));
  const i = Math.floor(x), r = x - i;
  return [coords[i][0] + (coords[i + 1][0] - coords[i][0]) * r, coords[i][1] + (coords[i + 1][1] - coords[i][1]) * r];
}

export function getDemoData() {
  const t = Date.now() / 1000;
  const out = emptyResult();
  TUNNELS.forEach((tun, ti) => {
    const len = tun.km[1] - tun.km[0];
    const nSeg = Math.max(2, Math.round(len / 1.0));
    for (const dir of ['S', 'N']) {
      const base = PROFILE[tun.id]?.[dir] || Array(tun.lanes).fill(80);
      for (let s = 0; s < nSeg; s++) {
        const km = +(tun.km[0] + (len * (s + 0.5)) / nSeg).toFixed(1);
        // 隧道後段（下坡/出口前）稍微降速，模擬壅塞蔓延
        const pos = dir === 'S' ? s / nSeg : 1 - s / nSeg;
        const lanes = base.map((b, laneId) => {
          const v = b + wave(t, ti * 7 + laneId * 2 + s) - pos * 6 * (b < 60 ? 1 : 0.3);
          const speed = Math.max(3, Math.round(v));
          return { laneId, speed, occupancy: Math.round(Math.max(2, 60 - speed * 0.6)), volume: 10 + ((s + laneId) % 4) };
        });
        out[tun.id][dir].segments.push({ vdId: `DEMO-${tun.id}-${dir}-${s}`, km, lanes });
      }
    }
    // 監視器：沿隧道等距配置
    const nCam = Math.max(2, Math.min(6, Math.round(len / 2.5) + 1));
    for (let c = 0; c < nCam; c++) {
      const f = nCam === 1 ? 0.5 : c / (nCam - 1);
      const [lat, lon] = lerp(tun.coords, f);
      const km = +(tun.km[0] + len * f).toFixed(1);
      const kmStr = `${Math.floor(km)}K+${String(Math.round((km % 1) * 1000)).padStart(3, '0')}`;
      out[tun.id].cctvs.push({
        id: `DEMO-CAM-${tun.id}-${c}`,
        name: `${tun.roadShort} ${tun.name} ${kmStr}`,
        km, dir: c % 2 ? 'N' : 'S', lat, lon, streamUrl: null, imageUrl: null, simulated: true,
      });
    }
  });
  return finalize(out, new Date().toISOString());
}
