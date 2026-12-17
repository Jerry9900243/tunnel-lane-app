// iPhone／瀏覽器的「車載模式」：把車機畫面直接放在手機上用
// - 開始畫面：點一下才能解鎖語音（iPhone 規定）、開啟螢幕常亮、開始定位
// - 螢幕常亮：Wake Lock（iOS 16.4+）；舊版改用無聲小影片循環播放
// - 手機直放（有開直向鎖定）時，把整個畫面轉 90 度變成橫向
// - 「📱 手機模式」回到一般手機畫面

const NOSLEEP_MP4 = 'data:video/mp4;base64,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';
let lock = null, video = null;

export function releaseAwake() {
  try { lock?.release?.(); } catch { /* ignore */ }
  lock = null;
  if (video) { video.pause(); video.remove(); video = null; }
}

export async function keepAwake() {
  try {
    if ('wakeLock' in navigator) {
      lock = await navigator.wakeLock.request('screen');
      lock.addEventListener?.('release', () => { lock = null; });
      return true;
    }
  } catch { /* 改用影片 */ }
  if (!video) {
    video = document.createElement('video');
    Object.assign(video, { src: NOSLEEP_MP4, muted: true, loop: true, playsInline: true });
    video.setAttribute('playsinline', ''); video.setAttribute('muted', '');
    video.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:0;top:0';
    document.body.append(video);
  }
  try { await video.play(); return true; } catch { return false; }
}

function applyRotation(map) {
  const portrait = window.innerHeight > window.innerWidth;
  const was = document.body.classList.contains('rot');
  document.body.classList.toggle('rot', portrait);
  if (portrait !== was && map) {
    // 轉 90 度時拖曳方向會跟手勢對不上 → 先關掉拖曳（跟隨模式會自動置中）
    if (portrait) map.dragging.disable(); else map.dragging.enable();
    setTimeout(() => { map.invalidateSize(false); window.dispatchEvent(new Event('carrotate')); }, 60);
  }
}

/**
 * @param {{ onStart: () => void, speak: (t: string) => void, getMap: () => any }} o
 */
// ── 停車 10 分鐘自動暫停（只在 iPhone／網頁車載模式）──
export function initIdlePause(o) {
  const IDLE_MS = 10 * 60e3;
  let lastMove = Date.now(), anchor = null, paused = false;
  const ov = document.getElementById('idleOv');
  const dist = (a, b) => { const r = Math.PI / 180; return Math.hypot((b.lon - a.lon) * r * Math.cos(a.lat * r), (b.lat - a.lat) * r) * 6371000; };
  const api = {
    note(loc) {
      const moved = (loc.speed != null && loc.speed > 2) || (anchor && dist(anchor, loc) > 150);
      if (!anchor || moved) { anchor = { lat: loc.lat, lon: loc.lon }; if (moved) lastMove = Date.now(); }
    },
    get paused() { return paused; },
  };
  setInterval(() => {
    if (paused || document.hidden || Date.now() - lastMove < IDLE_MS) return;
    paused = true;
    ov.hidden = false;
    o.pause();
    if (o.embedded) window.parent.__releaseAwake?.(); else releaseAwake();
  }, 30e3);
  ov.addEventListener('click', async () => {
    ov.hidden = true;
    paused = false;
    lastMove = Date.now(); anchor = null;
    if (o.embedded) window.parent.__keepAwake?.(); else await keepAwake();
    o.resume();
  });
  return api;
}

export function initWebCarMode(o) {
  document.body.classList.add('web');
  const ov = document.getElementById('webStart');
  document.getElementById('phoneBtn').hidden = false;
  applyRotation(o.getMap());
  window.addEventListener('resize', () => applyRotation(o.getMap()));
  window.addEventListener('orientationchange', () => setTimeout(() => applyRotation(o.getMap()), 200));
  // 從手機畫面按「車載模式」開啟（嵌在手機頁面上）：手機頁在點擊當下已解鎖語音、開了螢幕常亮 → 直接開始
  if (o.embedded) {
    document.getElementById('phoneBtn').addEventListener('click', () => window.parent.__closeCarMode?.());
    o.onStart();
    return;
  }
  ov.hidden = false;
  document.getElementById('phoneBtn').addEventListener('click', () => { location.href = './index.html'; });
  ov.addEventListener('click', async () => {
    ov.hidden = true;
    // 在點擊當下唸一句，iPhone 之後的語音提醒才會出聲
    try { if (typeof DeviceMotionEvent?.requestPermission === 'function') DeviceMotionEvent.requestPermission().catch(() => {}); } catch { /* ignore */ }
    o.speak('車載模式已啟動');
    await keepAwake();
    o.onStart();
  }, { once: true });
  // 切走再回來：重新要求螢幕常亮
  document.addEventListener('visibilitychange', () => { if (!document.hidden && ov.hidden) keepAwake(); });
}
