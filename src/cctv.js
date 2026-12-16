// 監視器：找附近的監視器、抓即時截圖（判斷有沒有訊號）、即時串流網址
import { dirGroup } from './data/freeway.js';

const N = window.LaneNative || null;
let seq = 0;
const pending = new Map();
window.__nativeSnapDone = (id, dataUrl) => {
  const p = pending.get(id);
  pending.delete(id);
  p?.(dataUrl || null);
};

/** 同一條路、同方向、里程 km 前後 radius 公里內的監視器（近的在前） */
export function camsNear(tr, road, dir, km, radius = 1) {
  if (!tr?.cctvs || !Number.isFinite(km)) return [];
  return tr.cctvs
    .filter((c) => c.road === road && Number.isFinite(c.km) && Math.abs(c.km - km) <= radius && (!c.dir || dirGroup(c.dir) === dir) && (c.streamUrl || c.imageUrl) && !c.simulated)
    .sort((a, b) => Math.abs(a.km - km) - Math.abs(b.km - km));
}

// 網頁版（iPhone 主畫面）：高公局的 http 監視器要經網站的 /cctv 中繼，不然 https 頁面會擋
// Android App 的車載模式：App 允許 http 圖片，直接載入（沒有 /cctv 中繼）
const ANDROID_EMBED = (() => { try { return !N && window.parent !== window && !!window.parent.Capacitor?.isNativePlatform?.(); } catch { return false; } })();
function webUrl(u) {
  if (ANDROID_EMBED) return u;
  try { if (/(^|\.)freeway\.gov\.tw$/.test(new URL(u).hostname)) return `./cctv?url=${encodeURIComponent(u)}`; } catch { /* ignore */ }
  return u;
}

/** 即時串流網址（車機走原生代理，網頁版走 /cctv 中繼） */
export function liveSrc(cam) {
  const u = cam.streamUrl || cam.imageUrl;
  if (!u) return null;
  return N ? `/__proxy?u=${encodeURIComponent(u)}&h=${encodeURIComponent('{}')}` : webUrl(u);
}

function rawSnap(url) {
  if (N?.snapshot) {
    return new Promise((resolve) => {
      const id = `s${++seq}`;
      pending.set(id, resolve);
      N.snapshot(id, url);
      setTimeout(() => { if (pending.has(id)) { pending.delete(id); resolve(null); } }, 7000);
    });
  }
  // 瀏覽器預覽：直接當成圖片載入（無法讀像素時視為可用）
  return new Promise((resolve) => {
    const img = new Image();
    if (!ANDROID_EMBED) img.crossOrigin = 'anonymous'; // Android 嵌入：不能讀像素，但圖片照樣顯示
    const t = setTimeout(() => { img.src = ''; resolve(null); }, 5000);
    img.onload = () => {
      clearTimeout(t);
      try {
        const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
        c.getContext('2d').drawImage(img, 0, 0);
        resolve(c.toDataURL('image/jpeg', 0.85));
      } catch { resolve(url); }
      img.src = '';
    };
    img.onerror = () => { clearTimeout(t); resolve(null); };
    img.src = `${url}${url.includes('?') ? '&' : '?'}_t=${Date.now()}`; // 避免拿到快取的同一張
  });
}

// 縮成 32×18 灰階，回傳 { lum: Float32Array, std, w }
function stats(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement('canvas'); c.width = 32; c.height = 18;
        const x = c.getContext('2d'); x.drawImage(img, 0, 0, 32, 18);
        const d = x.getImageData(0, 0, 32, 18).data;
        const lum = new Float32Array(32 * 18);
        let sum = 0;
        for (let i = 0; i < lum.length; i++) { lum[i] = d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11; sum += lum[i]; }
        const mean = sum / lum.length;
        let v = 0; for (const l of lum) v += (l - mean) ** 2;
        resolve({ lum, std: Math.sqrt(v / lum.length), w: img.naturalWidth });
      } catch { resolve({ lum: null, std: 99, w: img.naturalWidth }); }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/**
 * 抓一張確認有訊號的即時截圖。回傳 data URL；沒有訊號／讀不到回傳 null。
 * 判斷：畫面不能是一整片同色（黑屏、灰屏）；兩張相隔 1.2 秒的畫面要有變化（維修中的固定告示圖會一模一樣）。
 */
export async function liveSnapshot(cam) {
  // 網頁版優先用單張快照圖（Safari 讀連續串流的第一格不穩定）
  const url = N ? (cam.streamUrl || cam.imageUrl) : webUrl(cam.imageUrl || cam.streamUrl || '');
  if (!url) return null;
  const a = await rawSnap(url);
  if (!a) return null;
  const sa = await stats(a);
  if (!sa || sa.w < 120 || sa.std < 8) return null;
  if (!sa.lum || !cam.streamUrl || (!N && cam.imageUrl)) return a; // 瀏覽器無法讀像素、或只有單張快照圖（本來就久久才更新）：不做比對
  await new Promise((r) => setTimeout(r, 1200));
  const b = await rawSnap(url);
  if (!b) return a;
  const sb = await stats(b);
  if (!sb?.lum) return b;
  let diff = 0; for (let i = 0; i < sa.lum.length; i++) diff += Math.abs(sa.lum[i] - sb.lum[i]);
  diff /= sa.lum.length;
  return diff > 0.08 ? b : null; // 完全一樣（維修中的固定圖）才判定沒訊號；深夜車少的畫面也有雜訊變化
}
