// 搜尋地址／地點 → 導航
// - 搜尋：開放街圖的免費地址搜尋（Photon，失敗改用 Nominatim），只送出輸入的文字（和目前位置附近，讓結果先找附近）
// - 選好之後寫進 localStorage「nav-request」：車機畫面（Android Auto／車載模式）每 2 秒看一次，有新的就開始導航
//   （手機 App 和車機畫面共用同一個儲存空間；車機還沒開也沒關係，10 分鐘內開起來就會接著導航）
// - 最近搜尋的 6 個地點存在「nav-recent」，車機畫面的導航按鈕也會列出最近 2 個

import './navsearch.css';

const REQ_KEY = 'nav-request';
const RECENT_KEY = 'nav-recent';
const TW_BBOX = '119.3,21.8,122.1,25.4';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Photon 回傳的地點 → 顯示用名稱＋地址
function fromPhoton(f) {
  const p = f.properties || {}, [lon, lat] = f.geometry?.coordinates || [];
  const addr = [p.city || p.county, p.district, p.street, p.housenumber ? `${p.housenumber}號` : ''].filter(Boolean).join('');
  const name = p.name || (p.street ? `${p.street}${p.housenumber ? `${p.housenumber}號` : ''}` : addr) || '未命名地點';
  return { lat, lon, name, addr: addr && addr !== name ? addr : [p.state, p.city].filter(Boolean).join('') };
}
function fromNominatim(r) {
  const parts = String(r.display_name || '').split(',').map((x) => x.trim());
  return { lat: +r.lat, lon: +r.lon, name: r.name || parts[0] || '未命名地點', addr: parts.slice(1, 4).reverse().join('') };
}

export async function searchPlaces(q, near) {
  q = q.trim();
  if (!q) return [];
  const bias = near ? `&lat=${near.lat.toFixed(3)}&lon=${near.lon.toFixed(3)}` : '';
  try {
    const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=8&bbox=${TW_BBOX}${bias}`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    const list = (j.features || []).map(fromPhoton).filter((x) => Number.isFinite(x.lat) && Number.isFinite(x.lon));
    if (list.length) return list;
  } catch { /* 改用 Nominatim */ }
  const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=8&countrycodes=tw&accept-language=zh-TW&q=${encodeURIComponent(q)}`);
  if (!r.ok) throw new Error(`搜尋失敗（HTTP ${r.status}）`);
  return (await r.json()).map(fromNominatim).filter((x) => Number.isFinite(x.lat) && Number.isFinite(x.lon));
}

export function getRecent() {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]') || []; } catch { return []; }
}
function addRecent(p) {
  const list = getRecent().filter((x) => Math.abs(x.lat - p.lat) > 1e-4 || Math.abs(x.lon - p.lon) > 1e-4);
  list.unshift({ lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6), name: p.name, addr: p.addr || '' });
  localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 6)));
}

/** 送出導航要求（車機畫面會接手） */
export function requestNav(p) {
  addRecent(p);
  localStorage.setItem(REQ_KEY, JSON.stringify({ dest: { lat: p.lat, lon: p.lon, name: p.name }, at: Date.now() }));
}
/** 車機畫面：拿走還沒處理的導航要求（10 分鐘內） */
export function takeNavRequest() {
  try {
    const r = JSON.parse(localStorage.getItem(REQ_KEY) || 'null');
    if (!r) return null;
    localStorage.removeItem(REQ_KEY);
    return Date.now() - r.at < 10 * 60e3 ? r.dest : null;
  } catch { return null; }
}

/**
 * 搜尋畫面（全螢幕蓋在上面）：輸入地址或地點名稱 → 選結果 → onPick(place)
 * opts.near：目前位置（結果先找附近）、opts.extra(place)：結果下方額外按鈕（例如「設為家」）
 */
export function openNavSearch({ near, onPick, title = '搜尋地址或地點' } = {}) {
  document.getElementById('navSearchOv')?.remove();
  const ov = document.createElement('div');
  ov.id = 'navSearchOv';
  ov.className = 'ns-ov';
  ov.innerHTML = `<div class="ns-box">
    <div class="ns-head"><b>🧭 ${esc(title)}</b><button class="ns-x" aria-label="關閉">✕</button></div>
    <form class="ns-form"><input class="ns-in" type="search" enterkeyhint="search" placeholder="例如：台北101、汐止區新台五路一段100號" autocomplete="off" /><button class="ns-go" type="submit">搜尋</button></form>
    <div class="ns-list"></div>
  </div>`;
  document.body.appendChild(ov);
  const input = ov.querySelector('.ns-in'), list = ov.querySelector('.ns-list');
  const close = () => ov.remove();
  ov.querySelector('.ns-x').addEventListener('click', close);
  ov.addEventListener('click', (e) => { if (e.target === ov) close(); });
  const show = (items, head) => {
    list.innerHTML = (head ? `<div class="ns-sub">${esc(head)}</div>` : '') + (items.length
      ? items.map((p, i) => `<button class="ns-item" data-i="${i}"><b>📍 ${esc(p.name)}</b><span>${esc(p.addr || '')}</span></button>`).join('')
      : '<div class="ns-sub">找不到符合的地點，換個寫法試試（例如只打路名＋門牌，或地標名稱）</div>');
    list.querySelectorAll('.ns-item').forEach((b) => b.addEventListener('click', () => { const p = items[+b.dataset.i]; close(); onPick?.(p); }));
  };
  const recent = getRecent();
  if (recent.length) show(recent, '最近搜尋');
  ov.querySelector('.ns-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = input.value;
    if (!q.trim()) return;
    list.innerHTML = '<div class="ns-sub">搜尋中…</div>';
    try { show(await searchPlaces(q, near)); } catch (err) { list.innerHTML = `<div class="ns-sub">❌ ${esc(err.message || err)}（請確認網路）</div>`; }
  });
  setTimeout(() => input.focus(), 50);
  return close;
}
