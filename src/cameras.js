// 固定測速照相提醒：資料來自開放街圖（highway=speed_camera，GitHub 每月自動整理成 public/limits/cameras.json）
// 判斷「在我前方、同方向」：相機在行進方向 ±25° 內、偏離行進路線 45 公尺內；有標拍攝方向的，方向要跟行進方向差 70° 以內

const rad = (d) => (d * Math.PI) / 180;
let list = null, loading = null;

function load() {
  if (list || loading) return;
  loading = fetch('./limits/cameras.json').then((r) => (r.ok ? r.json() : null)).then((j) => { list = j?.cameras || []; }).catch(() => { list = []; });
}

const angDiff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

/**
 * 前方最近的測速照相：{ id, dist（公尺）, lim } 或 null
 * loc：{ lat, lon, heading }（heading 度，北＝0）
 */
export function cameraAhead(loc, maxM = 800) {
  load();
  if (!list?.length || !loc || loc.heading == null) return null;
  const kx = 111320 * Math.cos(rad(loc.lat)), ky = 110570;
  const hx = Math.sin(rad(loc.heading)), hy = Math.cos(rad(loc.heading));
  let best = null;
  for (const c of list) {
    const dx = (c.lon - loc.lon) * kx, dy = (c.lat - loc.lat) * ky;
    if (Math.abs(dx) > maxM || Math.abs(dy) > maxM) continue;
    const along = dx * hx + dy * hy, side = Math.abs(dx * hy - dy * hx);
    if (along < -10 || along > maxM || side > 45 || side > Math.max(20, along * 0.47)) continue;
    if (c.d != null && angDiff(c.d, loc.heading) > 70) continue;
    if (!best || along < best.dist) best = { id: `${c.lat},${c.lon}`, dist: Math.max(0, along), lim: c.lim ?? null };
  }
  return best;
}

// 提示音（網頁／手機車載模式用；Android Auto 走原生提示音）
let actx = null;
export function beep() {
  try {
    actx ||= new (window.AudioContext || window.webkitAudioContext)();
    const t0 = actx.currentTime;
    for (const [f, at] of [[1046.5, 0], [1318.5, 0.16]]) {
      const o = actx.createOscillator(), g = actx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + at); g.gain.exponentialRampToValueAtTime(0.35, t0 + at + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.25);
      o.connect(g).connect(actx.destination); o.start(t0 + at); o.stop(t0 + at + 0.3);
    }
  } catch { /* 沒有聲音就算了 */ }
}
