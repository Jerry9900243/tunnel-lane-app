// 平面道路的儀表板（仿 bZ4X 儀表比例 391×242，等比縮放到左側區塊）
// - 時速弧 0～280；斷開處顯示檔位（P／D／N，滑動切換）；右側短弧＝煞車力道（由減速度估算，由下往上亮）
// - 下方月牙光、中間限速＋駕駛輔助圖示、右側電瓶（先固定 82%）、左上外面溫度
// - 有車道資料（上國道）時：其他元件淡出，時速弧＋限速飛到車道畫面右上角，交給原本的雙圓
const NS = 'http://www.w3.org/2000/svg';
const W0 = 391, H0 = 242;
// 時速弧圓心、半徑（在 223×223 的方框裡）
const CX = 111.5, CY = 111.5, R = 100;
const A0 = -124, A1 = 50;     // 時速 0～280
const B0 = 70, B1 = 114;      // 煞車力道
const C0 = 128, C1 = 226;     // 下方月牙
const pt = (a, r = R) => [CX + r * Math.sin((a * Math.PI) / 180), CY - r * Math.cos((a * Math.PI) / 180)];
const f2 = (n) => n.toFixed(2);
const arc = (a, b, r = R, rev = false) => {
  const [x0, y0] = pt(rev ? b : a, r), [x1, y1] = pt(rev ? a : b, r);
  return `M${f2(x0)} ${f2(y0)} A${r} ${r} 0 ${Math.abs(b - a) > 180 ? 1 : 0} ${rev ? 0 : 1} ${f2(x1)} ${f2(y1)}`;
};
const lbl = (a, r, t, rot) => { const [x, y] = pt(a, r); return `<text x="${f2(x)}" y="${f2(y)}" transform="rotate(${rot} ${f2(x)} ${f2(y)})">${t}</text>`; };

const GAUGE_SVG = `<defs>
 <linearGradient id="cluAg" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#dff3ff"/><stop offset=".5" stop-color="#63b9ff"/><stop offset="1" stop-color="#2f78e6"/></linearGradient>
 <linearGradient id="cluBk" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#dff3ff"/><stop offset="1" stop-color="#63b9ff"/></linearGradient>
 <linearGradient id="cluMoon" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#2f7cf0" stop-opacity="0"/><stop offset=".22" stop-color="#3b8cf5" stop-opacity=".45"/><stop offset=".5" stop-color="#6fb4ff" stop-opacity="1"/><stop offset=".78" stop-color="#3b8cf5" stop-opacity=".45"/><stop offset="1" stop-color="#2f7cf0" stop-opacity="0"/></linearGradient>
 <filter id="cluGl" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="2.2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
 <filter id="cluMoonGl" x="-20%" y="-60%" width="140%" height="220%"><feGaussianBlur stdDeviation="4"/></filter>
 <clipPath id="cluOut"><path d="M-60 ${CY} A${R + 1} ${R + 1} 0 0 0 ${2 * CX + 60} ${CY} L${2 * CX + 60} ${2 * CY + 80} L-60 ${2 * CY + 80}Z M${CX - R - 1} ${CY} A${R + 1} ${R + 1} 0 0 0 ${CX + R + 1} ${CY} Z" clip-rule="evenodd"/></clipPath>
</defs>
<g class="clu-moon">
 <path d="${arc(C0, C1, R + 2)}" stroke="url(#cluMoon)" stroke-width="10" fill="none" filter="url(#cluMoonGl)" opacity=".75" clip-path="url(#cluOut)"/>
 <path d="${arc(C0, C1, R + 1)}" stroke="url(#cluMoon)" stroke-width="2.4" fill="none" filter="url(#cluGl)"/>
</g>
<path d="${arc(A0, A1)}" stroke="#1e4f98" stroke-width="5" fill="none" opacity=".5" stroke-linecap="round"/>
<path class="clu-prog" d="${arc(A0, A1)}" pathLength="1" stroke="url(#cluAg)" stroke-width="5" fill="none" stroke-linecap="round" filter="url(#cluGl)" stroke-dasharray="0 1"/>
${(() => { const [x0, y0] = pt(-80, R + 3), [x1, y1] = pt(-80, R - 3); return `<line x1="${f2(x0)}" y1="${f2(y0)}" x2="${f2(x1)}" y2="${f2(y1)}" stroke="#f2f8ff" stroke-width="2.2" stroke-linecap="round"/>`; })()}
<g class="clu-side">
 <path d="${arc(B0, B1)}" stroke="#1e4f98" stroke-width="4" fill="none" opacity=".5" stroke-linecap="round"/>
 <path class="clu-brk" d="${arc(B0, B1, R, true)}" pathLength="1" stroke="url(#cluBk)" stroke-width="4" fill="none" stroke-linecap="round" filter="url(#cluGl)" stroke-dasharray="0 1"/>
 <g class="clu-lbl">${lbl(A0 - 5, R + 9, '0', -38)}${lbl(A1 - 8, R + 9, '280', 40)}</g>
</g>`;

const C = '#e6f1ff';
const CAR = (x, y, w) => { const h = w * 0.62, k = w / 16; // 車頭（正面）剪影
  return `<path d="M${x} ${y + h} v${-3.4 * k} q0 ${-1.5 * k} ${1.3 * k} ${-2.2 * k} l${1.8 * k} ${-0.9 * k} q${4.9 * k} ${-1.7 * k} ${9.8 * k} 0 l${1.8 * k} ${0.9 * k} q${1.3 * k} ${0.7 * k} ${1.3 * k} ${2.2 * k} v${3.4 * k} h${-2.6 * k} v${-1.2 * k} h${-10.8 * k} v${1.2 * k}z" fill="${C}"/>`; };
// 車道循跡（方向盤＋車道線）
const IC_LTA = `<g fill="none" stroke="${C}" stroke-linecap="round">
 <path d="M2 23 L15 2" stroke-width="2"/><path d="M46 23 L33 2" stroke-width="2"/>
 <path d="M17 5 h14" stroke-width="1.8" opacity=".8"/><path d="M14 8.6 h20" stroke-width="1.8" opacity=".85"/><path d="M11 12.2 h26" stroke-width="1.9"/>
 <path d="M15.5 12.2 v9.5 M32.5 12.2 v9.5" stroke-width="1.9"/>
 <circle cx="24" cy="17.6" r="5.4" stroke-width="1.8"/><path d="M18.8 16.6 h3.6 M25.6 16.6 h3.6 M24 19.2 v3.6" stroke-width="1.6"/></g>
 <circle cx="24" cy="17.6" r="1.9" fill="${C}"/>`;
// 車道偏離警示（車頭＋兩側車道線）
const IC_LDA = `<g fill="none" stroke="${C}" stroke-width="2.2" stroke-linecap="round"><path d="M2 21 L8 2"/><path d="M24 21 L18 2"/></g>${CAR(5.5, 8, 15)}`;
// 雷達定速（俯視車＋前方雷達波＋兩側括號）
const IC_ACC = `<g fill="none" stroke="${C}" stroke-linecap="round"><path d="M5 5 q7 -6 14 0" stroke-width="1.8"/><path d="M4 8 q-4 6 0 13" stroke-width="1.8"/><path d="M20 8 q4 6 0 13" stroke-width="1.8"/></g>
 <rect x="8" y="7" width="8" height="15" rx="3.2" fill="none" stroke="${C}" stroke-width="1.7"/><path d="M9.6 10.5 h4.8 v3.2 h-4.8z M9.6 17.5 h4.8" fill="${C}" stroke="${C}" stroke-width=".8"/>`;
// 車身穩定（車頭＋下方兩道打滑痕）
const IC_VSC = `${CAR(3, 1, 16)}<g fill="none" stroke="${C}" stroke-width="1.9" stroke-linecap="round"><path d="M7 13 q-3 3 0 5.5 q2.5 2.2 -.5 4.5"/><path d="M15 13 q3 3 0 5.5 q-2.5 2.2 .5 4.5"/></g>`;
// 煞車踏板
const IC_PEDAL = `<g fill="none" stroke="${C}" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"><path d="M3.5 1.5 h11 q1.6 0 1.4 1.6 l-1.3 7.6 q-.25 1.5 -1.8 1.5 h-7.6 q-1.55 0 -1.8 -1.5 l-1.3 -7.6 q-.2 -1.6 1.4 -1.6z"/><path d="M5.6 4.6 h6.8 M6 7.4 h6"/><path d="M9 12.2 v3.3"/></g>`;
// 電瓶
const IC_BATT = `<g fill="none" stroke="${C}" stroke-width="1.5"><rect x="1" y="3.5" width="20" height="10" rx="1"/><path d="M4.5 3.5 v-2 h3 v2 M14.5 3.5 v-2 h3 v2"/></g><path d="M4.5 8.5 h3.4 M6.2 6.8 v3.4 M14.4 8.5 h3.4" stroke="${C}" stroke-width="1.3"/>`;

const svg = (cls, vb, inner) => `<svg class="${cls}" viewBox="${vb}" aria-hidden="true">${inner}</svg>`;

export class Cluster {
  constructor(host) {
    this.host = host;
    const el = document.createElement('div');
    el.id = 'cluster';
    el.className = 'clu off';
    el.innerHTML = `<div class="clu-bg"></div>
<div class="clu-box">
  <div class="clu-line" style="left:0;top:40px;width:96px"></div>
  <div class="clu-line r" style="right:0;top:132px;width:78px"></div><div class="clu-line r" style="right:0;top:170px;width:78px"></div>
  <div class="clu-temp clu-f" hidden></div>
  <div class="clu-fly">${svg('clu-gauge', '0 0 223 223', GAUGE_SVG)}<div class="clu-spd"><span class="clu-spdw"><b class="clu-num">0</b><span class="clu-unit">km/h</span></span></div></div>
  <div class="clu-gear clu-f"><span>P</span></div>
  <div class="clu-lim"><b>–</b></div>
  ${svg('clu-ic clu-f lta', '0 0 48 24', IC_LTA)}
  ${svg('clu-ic clu-f lda', '0 0 26 22', IC_LDA)}
  ${svg('clu-ic clu-f acc', '0 0 24 23', IC_ACC)}
  ${svg('clu-ic clu-f vsc', '0 0 22 24', IC_VSC)}
  ${svg('clu-ic clu-f pedal', '0 0 18 16', IC_PEDAL)}
  <div class="clu-batt clu-f">${svg('', '0 0 22 14', IC_BATT)}<span>82%</span></div>
</div>`;
    host.appendChild(el);
    this.el = el;
    this.box = el.querySelector('.clu-box');
    this.fly = el.querySelector('.clu-fly');
    this.lim = el.querySelector('.clu-lim');
    this.num = el.querySelector('.clu-num');
    this.prog = el.querySelector('.clu-prog');
    this.brkEl = el.querySelector('.clu-brk');
    this.gearBox = el.querySelector('.clu-gear');
    this.tempEl = el.querySelector('.clu-temp');
    this.gear = 'P';
    this.mode = 'off';     // off | on | lanes
    this.limText = '';
    if (window.ResizeObserver) new ResizeObserver(() => this.layout()).observe(host);
  }

  // 等比縮放：391×242 放進左側區塊，置中（稍微偏上）
  layout() {
    const W = this.host.clientWidth, H = this.host.clientHeight;
    if (!W || !H) return;
    const s = Math.min(W / W0, (H * 0.92) / H0);
    const ox = (W - W0 * s) / 2, oy = Math.max(0, (H - H0 * s) / 2 - H * 0.03);
    if (this.s === s && this.ox === ox && this.oy === oy) return;
    this.s = s; this.ox = ox; this.oy = oy;
    this.box.style.transform = `translate(${ox.toFixed(1)}px, ${oy.toFixed(1)}px) scale(${s.toFixed(4)})`;
  }

  // ── 數值 ──
  setSpeed(shown, disp) {
    this.num.textContent = disp == null ? '–' : String(disp);
    const f = Math.max(0, Math.min(1, (shown ?? 0) / 280));
    this.prog.setAttribute('stroke-dasharray', `${f < 0.004 ? 0 : f.toFixed(4)} 1`);
    this.prog.style.opacity = f < 0.004 ? '0' : '1';
    this.el.classList.toggle('stopped', !disp);
  }
  setBrake(v) {
    const f = Math.max(0, Math.min(1, v));
    this.brkEl.setAttribute('stroke-dasharray', `${f < 0.01 ? 0 : f.toFixed(3)} 1`);
    this.brkEl.style.opacity = f < 0.01 ? '0' : '1';
  }
  setLimit(lim) {
    const t = lim == null ? '' : String(lim);
    if (t === this.limText) return;
    this.limText = t;
    this.lim.querySelector('b').textContent = t || '–';
    this.lim.classList.toggle('none', !t);
    this.lim.classList.toggle('w3', t.length >= 3);
  }
  setOver(over) { this.el.classList.toggle('over', !!over); }
  setTemp(c) {
    if (c == null) { this.tempEl.hidden = true; return; }
    this.tempEl.hidden = false;
    const html = `${Math.round(c)}<small>℃</small>`;
    if (this.tempEl.innerHTML !== html) this.tempEl.innerHTML = html;
  }
  // 檔位切換：舊字往上滑出、新字從下滑入
  setGear(g) {
    if (g === this.gear) return;
    this.gear = g;
    const old = this.gearBox.querySelector('span:not(.out)');
    if (old) { old.classList.add('out'); setTimeout(() => old.remove(), 500); }
    const n = document.createElement('span');
    n.textContent = g;
    n.className = 'in';
    this.gearBox.appendChild(n);
    requestAnimationFrame(() => requestAnimationFrame(() => n.classList.remove('in')));
  }

  // ── 顯示／切換 ──
  // 目標（車道畫面右上角雙圓）位置換算成儀表內部座標的 transform
  flyTf(cx, cy, size, ex, ey, esz) {
    const s = this.s;
    const tx = (cx - this.ox) / s - ex, ty = (cy - this.oy) / s - ey;
    return `translate(${tx.toFixed(1)}px, ${ty.toFixed(1)}px) scale(${(size / (esz * s)).toFixed(4)})`;
  }
  targets(t) {
    // 時速弧：方框 223（左上 84.5, 8.5），中心 (196,120)，看得到的環直徑約 205
    const gt = this.flyTf(t.cur.cx, t.cur.cy, t.cur.d * 0.9, 196, 120, 205);
    // 限速：中心 (145,129)、直徑 28
    const lt = t.lim ? this.flyTf(t.lim.cx, t.lim.cy, t.lim.d, 145, 129, 28) : this.flyTf(t.cur.cx, t.cur.cy, t.cur.d * 0.4, 145, 129, 28);
    return { gt, lt };
  }
  showNow() {
    this.layout();
    this.mode = 'on';
    this.el.classList.add('noanim');
    this.el.classList.remove('off', 'lanes', 'gone');
    this.fly.style.transform = ''; this.lim.style.transform = '';
    requestAnimationFrame(() => requestAnimationFrame(() => this.el.classList.remove('noanim')));
  }
  hideNow() {
    this.mode = 'off';
    this.el.classList.add('off');
  }
  // 上國道：飛到右上角（done 在動畫結束時呼叫，交給原本的雙圓）
  toLanes(t, done) {
    if (this.mode === 'off') { done?.(); return; }
    this.layout();
    this.mode = 'lanes';
    const { gt, lt } = this.targets(t);
    this.el.classList.remove('gone');
    this.el.classList.add('lanes');
    this.fly.style.transform = gt; this.lim.style.transform = lt;
    clearTimeout(this.doneT);
    this.doneT = setTimeout(() => { if (this.mode === 'lanes') { this.el.classList.add('gone'); done?.(); } }, 950);
  }
  // 下國道：從右上角雙圓的位置展開回儀表
  fromLanes(t) {
    this.layout();
    clearTimeout(this.doneT);
    const { gt, lt } = this.targets(t);
    this.el.classList.add('noanim');
    this.el.classList.remove('off', 'gone');
    this.el.classList.add('lanes');
    this.fly.style.transform = gt; this.lim.style.transform = lt;
    void this.el.offsetWidth;
    this.mode = 'on';
    requestAnimationFrame(() => {
      this.el.classList.remove('noanim', 'lanes');
      this.fly.style.transform = ''; this.lim.style.transform = '';
    });
  }
}

// ── 外面溫度：用手機位置查氣象（Open-Meteo，免金鑰），位置只取到小數 2 位（約 1 公里），每 10 分鐘更新 ──
const temp = { c: null, at: 0, lat: null, lon: null, busy: false };
export function outsideTemp(loc, onUpdate) {
  if (!loc || temp.busy) return temp.c;
  const now = Date.now();
  const moved = temp.lat == null || Math.abs(loc.lat - temp.lat) > 0.05 || Math.abs(loc.lon - temp.lon) > 0.05;
  if (now - temp.at < (moved ? 60e3 : 600e3)) return temp.c;
  temp.busy = true; temp.at = now;
  const la = loc.lat.toFixed(2), lo = loc.lon.toFixed(2);
  fetch(`https://api.open-meteo.com/v1/forecast?latitude=${la}&longitude=${lo}&current=temperature_2m`)
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      const c = j?.current?.temperature_2m;
      if (Number.isFinite(c)) { temp.c = c; temp.lat = loc.lat; temp.lon = loc.lon; onUpdate?.(c); }
    })
    .catch(() => {})
    .finally(() => { temp.busy = false; });
  return temp.c;
}
