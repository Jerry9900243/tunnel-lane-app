// 開啟 App 的載入動畫（約 4 秒）：光粒從四面八方飛進來，聚成發光光暈環包住霓虹 Logo，停頓一下後四散淡出
// - 只在「冷啟動」播一次：滑到背景再回來不會重播；同一次開啟中重新整理也不會（sessionStorage 記住）
// - 直式、橫式都置中，大小依螢幕短邊縮放
const KEY = 'boot-anim-shown';

/** 有播時回傳一個物件（沒播回傳 false）：
 *  - 傳 { waitSound: true }：先停在黑畫面，等呼叫端在開機音「真正開始響」時呼叫 .go()，動畫才開始 → 畫面跟聲音對齊
 *    （最多等 1.5 秒，聲音出不來也照常播）
 *  - onStart：動畫真正開始的那一刻（用來排「車載模式已啟動」語音） */
export const BOOT_MS = 4000;
export function playBootAnim({ waitSound = false, onStart, onFirstFrame } = {}) {
  try { if (sessionStorage.getItem(KEY)) { document.getElementById('bootCover')?.remove(); return false; } sessionStorage.setItem(KEY, '1'); } catch { /* 不能記就照播 */ }
  const cv = document.createElement('canvas');
  cv.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;z-index:99999;pointer-events:none;background:#02040a';
  document.body.appendChild(cv);
  const ctl = { went: false, go: () => {} };
  let done = false;
  // 動畫出錯或拿不到畫面大小：拿掉黑幕、照常進主畫面（不會卡在黑／藍畫面）
  const bail = (why) => {
    if (done) return; done = true;
    console.warn('開機動畫略過：', why);
    cv.remove(); document.getElementById('bootCover')?.remove();
    if (!ctl.went) { ctl.went = true; onStart?.(); }
  };
  // 車機畫面剛建立時網頁可能還沒有大小（0×0）：等到有大小才開始（最多 3 秒）
  const t0 = performance.now();
  const wait = () => {
    if (done) return;
    if (innerWidth > 50 && innerHeight > 50) { try { run(); } catch (e) { bail(e); } return; }
    if (performance.now() - t0 > 3000) { bail('沒有畫面大小'); return; }
    requestAnimationFrame(wait);
  };
  requestAnimationFrame(wait);
  if (!waitSound) { ctl.went = true; onStart?.(); }
  return ctl;

  function run() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = innerWidth, H = innerHeight;
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  const c = cv.getContext('2d');
  c.scale(dpr, dpr);
  const base = Math.min(W, H) / 480;
  const CX = W / 2, CY = H / 2 - 4 * base, S = 0.34 * base, RING = 118 * base;
  const clamp = (x) => Math.min(1, Math.max(0, x));
  const ease = (x) => { x = clamp(x); return x * x * (3 - 2 * x); };
  const eio = (x) => { x = clamp(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
  const eo = (x) => 1 - Math.pow(1 - clamp(x), 3);

  // 霓虹 Logo（隧道拱門＋雙車道）
  function drawLogo(g, glow) {
    g.save(); g.translate(CX - 256 * S, CY - 256 * S); g.scale(S, S); g.lineJoin = 'round'; g.lineCap = 'round';
    const L = (w, col, blur) => { g.lineWidth = w; g.strokeStyle = col; g.shadowColor = col; g.shadowBlur = blur * glow * base; };
    let gr = g.createLinearGradient(150, 430, 256, 250); gr.addColorStop(0, 'rgba(34,211,238,.55)'); gr.addColorStop(1, 'rgba(16,185,129,.15)');
    g.fillStyle = gr; g.beginPath(); g.moveTo(150, 430); g.lineTo(236, 250); g.lineTo(256, 250); g.lineTo(256, 430); g.closePath(); g.fill();
    gr = g.createLinearGradient(362, 430, 256, 250); gr.addColorStop(0, 'rgba(217,70,239,.55)'); gr.addColorStop(1, 'rgba(129,140,248,.15)');
    g.fillStyle = gr; g.beginPath(); g.moveTo(256, 430); g.lineTo(256, 250); g.lineTo(276, 250); g.lineTo(362, 430); g.closePath(); g.fill();
    L(14, '#38bdf8', 26); g.beginPath(); g.moveTo(56, 430); g.lineTo(56, 250); g.arc(256, 250, 200, Math.PI, 0); g.lineTo(456, 430); g.stroke();
    L(8, '#818cf8', 18); g.beginPath(); g.moveTo(110, 430); g.lineTo(110, 260); g.arc(256, 260, 146, Math.PI, 0); g.lineTo(402, 430); g.stroke();
    L(6, '#67e8f9', 14); g.beginPath(); g.moveTo(150, 430); g.lineTo(236, 250); g.moveTo(362, 430); g.lineTo(276, 250); g.stroke();
    L(5, '#f0f9ff', 12); g.setLineDash([22, 16]); g.beginPath(); g.moveTo(256, 430); g.lineTo(256, 256); g.stroke(); g.setLineDash([]);
    for (const x of [160, 352]) { g.shadowColor = '#a5f3fc'; g.shadowBlur = 24 * glow * base; g.fillStyle = '#e0f2fe'; g.beginPath(); g.arc(x, 230, 10, 0, Math.PI * 2); g.fill(); }
    g.restore();
  }
  // Logo 上取樣目標點
  const off = document.createElement('canvas'); off.width = Math.ceil(W); off.height = Math.ceil(H);
  const og = off.getContext('2d'); drawLogo(og, 0);
  const img = og.getImageData(0, 0, off.width, off.height).data;
  const logoPts = [];
  const step = Math.max(2, Math.round(2 * base));
  const x0 = Math.max(0, Math.floor(CX - 260 * S)), x1 = Math.min(off.width, Math.ceil(CX + 260 * S));
  const y0 = Math.max(0, Math.floor(CY - 260 * S)), y1 = Math.min(off.height, Math.ceil(CY + 260 * S));
  for (let y = y0; y < y1; y += step) for (let x = x0; x < x1; x += step) { const i = (y * off.width + x) * 4; if (img[i + 3] > 90) logoPts.push([x, y, `rgb(${img[i]},${img[i + 1]},${img[i + 2]})`]); }
  const ringPts = [];
  for (let k = 0; k < 720; k++) { const a = (k / 720) * Math.PI * 2; ringPts.push([CX + Math.cos(a) * RING, CY + Math.sin(a) * RING, 'rgb(140,210,255)']); }
  const far = Math.hypot(W, H) / 2;
  const N = Math.round(Math.min(2400, 1500 + 700 * base));
  const parts = [];
  for (let k = 0; k < N; k++) {
    const ring = k < N * 0.58 || !logoPts.length;
    const src = ring ? ringPts : logoPts;
    const p = src[Math.floor(Math.random() * src.length)];
    const a = Math.random() * Math.PI * 2, r = far * (0.6 + Math.random() * 0.9);
    parts.push({ sx: CX + Math.cos(a) * r, sy: CY + Math.sin(a) * r, tx: p[0], ty: p[1], col: p[2], ring, d: Math.random() * 0.45, sw: (Math.random() - 0.5) * 1.4,
      ba: Math.atan2(p[1] - CY, p[0] - CX) + (Math.random() - 0.5) * 0.8, bs: (260 + Math.random() * 420) * Math.max(1, far / 470), sz: (0.7 + Math.random() * 1.3) * Math.max(1, base * 0.8) });
  }
  const K = 1.16, T = 3.45; // 時間軸（秒）× K ≈ 4 秒
  // 動畫時鐘：照真實時間走（跟開機音對齊）；只有手機忙到卡超過 0.1 秒時才吃掉多的時間，不會一次跳一大段
  let clock = 0, last = 0, covered = false, started = !waitSound, firstDone = false;
  function frame(now) { try { frame0(now); } catch (e) { bail(e); } }
  function frame0(now) {
    // 第一格真的畫出來（車機畫面確定看得到）才通知呼叫端放開機音；等聲音的上限 1.5 秒也從這時開始算
    if (!firstDone) { firstDone = true; onFirstFrame?.(); if (waitSound) setTimeout(go, 1500); }
    if (!started) { c.fillStyle = '#02040a'; c.fillRect(0, 0, W, H); requestAnimationFrame(frame); return; }
    clock += last ? Math.min(0.1, (now - last) / 1000) : 0; last = now;
    const t = clock / K;
    c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1; c.fillStyle = '#02040a'; c.fillRect(0, 0, W, H);
    const bg = c.createRadialGradient(CX, CY, 0, CX, CY, far);
    bg.addColorStop(0, `rgba(30,64,175,${0.25 * ease(t / 1.2) * (1 - ease((t - 2.3) / 0.8))})`); bg.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = bg; c.fillRect(0, 0, W, H);
    c.globalCompositeOperation = 'lighter';
    const conv = (t - 0.05) / 1.25, burst = eo((t - 2.4) / 0.9), burstA = ease((t - 2.6) / 0.75), logoIn = ease((t - 0.95) / 0.45), logoOut = ease((t - 2.4) / 0.3);
    for (const q of parts) {
      const p = eio((conv - q.d) / (1 - q.d));
      const ang = q.sw * (1 - p), dx = q.sx - q.tx, dy = q.sy - q.ty;
      let x = q.tx + (dx * Math.cos(ang) - dy * Math.sin(ang)) * (1 - p), y = q.ty + (dx * Math.sin(ang) + dy * Math.cos(ang)) * (1 - p);
      x += Math.cos(q.ba) * q.bs * burst; y += Math.sin(q.ba) * q.bs * burst;
      const a = (0.25 + 0.75 * p) * (1 - burstA) * (q.ring ? 1 : 1 - 0.75 * logoIn * (1 - logoOut));
      if (a <= 0.01) continue;
      c.strokeStyle = q.col; c.globalAlpha = a; c.lineWidth = q.sz;
      const vx = dx * (1 - p) * 0.03 + Math.cos(q.ba) * q.bs * burst * 0.04, vy = dy * (1 - p) * 0.03 + Math.sin(q.ba) * q.bs * burst * 0.04;
      c.beginPath(); c.moveTo(x, y); c.lineTo(x + vx, y + vy + 0.01); c.stroke();
    }
    c.globalAlpha = 1;
    // 光暈環：沒有實線，只有柔和的發光帶，輕微呼吸
    const rg = ease((t - 1.1) / 0.3) * (1 - logoOut);
    if (rg > 0) {
      const br = 0.85 + 0.15 * Math.sin(t * 5), w = 26 * base;
      const hg = c.createRadialGradient(CX, CY, RING - w, CX, CY, RING + w);
      hg.addColorStop(0, 'rgba(56,189,248,0)'); hg.addColorStop(0.42, `rgba(56,189,248,${0.22 * rg * br})`); hg.addColorStop(0.5, `rgba(165,243,252,${0.38 * rg * br})`);
      hg.addColorStop(0.58, `rgba(129,140,248,${0.2 * rg * br})`); hg.addColorStop(1, 'rgba(129,140,248,0)');
      c.fillStyle = hg; c.beginPath(); c.arc(CX, CY, RING + w, 0, Math.PI * 2); c.fill();
    }
    const fl = Math.max(0, 1 - Math.abs(t - 1.35) / 0.25);
    if (fl > 0) { const fg = c.createRadialGradient(CX, CY, 0, CX, CY, 260 * base); fg.addColorStop(0, `rgba(165,243,252,${0.35 * fl})`); fg.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = fg; c.fillRect(0, 0, W, H); }
    if (logoIn > 0 && logoOut < 1) {
      c.save(); const sc = 1 + 0.25 * logoOut; c.translate(CX, CY); c.scale(sc, sc); c.translate(-CX, -CY);
      c.globalAlpha = logoIn * (1 - logoOut); drawLogo(c, 0.8 + 0.4 * Math.sin(Math.max(0, t - 1.1) * 6)); c.restore(); c.globalAlpha = 1;
    }
    if (!covered) { covered = true; document.getElementById('bootCover')?.remove(); }
    // 最後 0.6 秒整個淡出，露出 App 畫面
    cv.style.opacity = String(1 - ease((t - (T - 0.6)) / 0.6));
    if (t < T) requestAnimationFrame(frame); else { done = true; cv.remove(); }
  }
  ctl.go = () => { if (done || (started === true && ctl.went)) return; started = true; ctl.went = true; last = 0; clock = 0; onStart?.(); };
  const go = ctl.go;
  frame(performance.now());
  }
}
