// 平面道路的儀表板（仿 bZ4X 儀表比例 391×242，等比縮放到左側區塊）
// - 時速弧 0～280；斷開處顯示檔位（P／D／N，滑動切換）；右側短弧＝煞車力道（由減速度估算，由下往上亮）
// - 下方月牙光、中間限速＋駕駛輔助圖示、右側手機電量、左上外面溫度
// - 有車道資料（上國道）時：其他元件淡出，時速弧＋限速飛到車道畫面右上角，交給原本的雙圓
const NS = 'http://www.w3.org/2000/svg';
const W0 = 391, H0 = 242;
// 時速弧圓心、半徑（在 223×223 的方框裡）
const CX = 111.5, CY = 111.5, R = 100;
const A0 = -124, A1 = 46;     // 時速 0～280（46°～74° 的缺口放檔位，缺口中心 60°）
const B0 = 74, B1 = 114;      // 煞車力道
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
// 以下三個圖示照原廠儀表重畫：車道循跡（灰色待命）、車道偏離警示、雷達定速
const L = '#d8dbe0';
// 車道循跡：兩側車道線（下寬上窄）、手握方向盤，中間橫線＝車距段數（第一段：離前車最近）
const IC_LTA = `<g fill="${L}">
 <path d="M.3 22.9 L4.6 22.9 L21 .7 L19.3 .3z"/><path d="M59.7 22.9 L55.4 22.9 L39 .7 L40.7 .3z"/>
 <circle cx="29.8" cy="22.3" r="4.8"/>
 <path d="M23.3 16 q-2.6 0 -3.2 2.4 l-.9 5.6 q-.2 2.4 2.2 2.6 h1.6 q.9 0 .6 -1 l-1 -3.6 q-.4 -2.6 .7 -4.6z"/><path d="M 36.3 16 q 2.6 0 3.2 2.4 l 0.9 5.6 q 0.2 2.4 -2.2 2.6 h -1.6 q -0.9 0 -0.6 -1 l 1 -3.6 q 0.4 -2.6 -0.7 -4.6 z"/></g>
 <g fill="none" stroke="${L}" stroke-linecap="round"><path d="M12.2 17.2 v-.6 q0 -1.2 1.2 -1.2 h32.8 q1.2 0 1.2 1.2 v.6" stroke-width="1.4"/>
 <path d="M23.4 23.2 A7.1 7.1 0 1 1 36.2 23.2" stroke-width="1.8"/></g>`;
// 車道偏離警示：車頭＋兩側虛線車道
const IC_LDA = `<g stroke="${L}" stroke-width="2.1" stroke-linecap="butt"><path d="M.8 16.6 L2.6 13 M3.6 11 L5.4 7.4 M6.4 5.4 L8.2 1.8"/><path d="M27.2 16.6 L25.4 13 M24.4 11 L22.6 7.4 M21.6 5.4 L19.8 1.8"/></g>
 <path d="M7.6 13.4 v-3.2 q0 -1 .9 -1.4 l1 -.4 l1.3 -2.6 q.4 -.8 1.3 -.8 h4.8 q.9 0 1.3 .8 l1.3 2.6 l1 .4 q.9 .4 .9 1.4 v3.2 h-1.8 v1.4 h-2 v-1.4 h-6.2 v1.4 h-2 v-1.4z" fill="${L}"/>
 <path d="M11.6 8.2 l.9 -1.8 h3 l.9 1.8z" fill="#11161f"/>`;
// 雷達定速：車頭＋下方速度錶＋右側小箭頭
const IC_CCS = `<path d="M.6 8 v-2.6 q0 -.8 .7 -1.1 l.8 -.3 l1 -2.1 q.3 -.7 1.1 -.7 h3.9 q.8 0 1.1 .7 l1 2.1 l.8 .3 q.7 .3 .7 1.1 v2.6 h-1.5 v1.1 h-1.6 v-1.1 h-5 v1.1 h-1.6 v-1.1z" fill="${L}"/>
 <path d="M3.8 4.6 l.7 -1.4 h2.5 l.7 1.4z" fill="#11161f"/>
 <g fill="none" stroke="${L}" stroke-linecap="round"><path d="M2.6 15.6 a7.4 7.4 0 0 1 14.8 0" stroke-width="1.6"/>
 <path d="M4.6 12 l1 .7 M7.2 9.9 l.5 1 M10 9.2 v1.1 M12.8 9.9 l-.5 1 M15.4 12 l-1 .7" stroke-width="1.2"/>
 <path d="M10 15.4 L13.3 11.4" stroke-width="1.6"/><path d="M17.8 3.4 L14.6 6.8" stroke-width="1.7"/><path d="M14.4 4.6 v2.4 h2.4" stroke-width="1.5"/></g>
 <circle cx="10" cy="15.4" r="1.3" fill="${L}"/>`;
// 煞車踏板
const IC_PEDAL = `<g fill="none" stroke="${C}" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"><path d="M3.5 1.5 h11 q1.6 0 1.4 1.6 l-1.3 7.6 q-.25 1.5 -1.8 1.5 h-7.6 q-1.55 0 -1.8 -1.5 l-1.3 -7.6 q-.2 -1.6 1.4 -1.6z"/><path d="M5.6 4.6 h6.8 M6 7.4 h6"/><path d="M9 12.2 v3.3"/></g>`;
// 電瓶
const IC_BATT = `<g fill="none" stroke="${C}" stroke-width="1.5"><rect x="1" y="3.5" width="20" height="10" rx="1"/><path d="M4.5 3.5 v-2 h3 v2 M14.5 3.5 v-2 h3 v2"/></g><path d="M4.5 8.5 h3.4 M6.2 6.8 v3.4 M14.4 8.5 h3.4" stroke="${C}" stroke-width="1.3"/>`;

// 水溫計（溫度計插在波浪上）、油箱
const IC_COOL = `<g fill="none" stroke="${C}" stroke-width="1.4" stroke-linecap="round"><path d="M7.5 1.5 v8.2"/><path d="M7.5 3.5 h2.6 M7.5 6 h2.6"/><circle cx="7.5" cy="11" r="2" fill="${C}"/><path d="M1 15.2 q1.6 -1.2 3.2 0 t3.2 0 t3.2 0 t3.2 0"/></g>`;
// 機油壺（機油壓力）
const IC_OIL = `<g fill="none" stroke="${C}" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"><path d="M5 5.5 h7 l2.4 1.8 L19.4 4 l.8 1.2 -5.6 7.3 H5z"/><path d="M5 7 L1.4 5.6 v3 L5 10.4 M8.5 5.5 V3 M6.8 3 h3.4"/></g><path d="M20.6 8.4 q1.3 1.9 0 2.7 q-1.3 -.8 0 -2.7z" fill="${C}"/>`;
// 閃電（電壓）
const IC_BOLT = `<path d="M8.6 .8 L2 9.2 h4.4 L5.2 15.2 L12 6.4 H7.4z" fill="none" stroke="${C}" stroke-width="1.4" stroke-linejoin="round"/>`;
const IC_FUEL = `<g fill="none" stroke="${C}" stroke-width="1.3" stroke-linejoin="round"><rect x="1" y="1.5" width="7" height="11.5" rx="1"/><path d="M2.6 4 h3.8 v2.6 h-3.8z" fill="${C}"/><path d="M8 5.5 h1.6 q1 0 1 1 v4.4 q0 1 .9 1 q.9 0 .9 -1 v-6.2 l-1.8 -1.9"/></g>`;

const svg = (cls, vb, inner) => `<svg class="${cls}" viewBox="${vb}" aria-hidden="true">${inner}</svg>`;

// 接了 OBD 時，底部預留電子看板的高度（背景照樣鋪滿到底，只有內容往上縮）
const ledReserve = () => (document.body.classList.contains('obd-res') ? parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ledres')) || 64 : 0);

export class Cluster {
  constructor(host, { big = false } = {}) {
    this.host = host;
    this.big = big;
    const el = document.createElement('div');
    el.id = 'cluster';
    el.className = 'clu off';
    el.innerHTML = `<div class="clu-bg"></div>
<div class="clu-box">
  <div class="clu-line" style="left:0;top:40px;width:96px"></div>
  <div class="clu-line r clu-low" style="right:0;top:132px;width:78px"></div><div class="clu-line r clu-low" style="right:0;top:170px;width:78px"></div>
  <div class="clu-temp clu-f" hidden></div>
  <div class="clu-mid">
  <div class="clu-fly">${svg('clu-gauge', '0 0 223 223', GAUGE_SVG)}<div class="clu-spd"><span class="clu-spdw"><b class="clu-num">0</b><span class="clu-unit">km/h</span></span></div></div>
  <div class="clu-gear clu-f"><span>P</span></div>
  <div class="clu-lim"><b>–</b></div>
  ${svg('clu-ic clu-f lta', '0 0 60 27', IC_LTA)}
  ${svg('clu-ic clu-f lda', '0 0 28 17', IC_LDA)}
  ${svg('clu-ic clu-f ccs', '0 0 19 16', IC_CCS)}
  ${svg('clu-ic clu-f pedal', '0 0 18 16', IC_PEDAL)}
  </div>
  <div class="clu-batt clu-f clu-low" hidden>${svg('', '0 0 22 14', IC_BATT)}<span class="clu-pct"></span></div>
  <div class="clu-line r clu-obdl" style="right:0;top:40px;width:96px" hidden></div>
  <div class="clu-cool clu-f" hidden>${svg('', '0 0 15 17', IC_COOL)}<span></span></div>
  <div class="clu-oilp clu-f" hidden>${svg('', '0 0 22 14', IC_OIL)}<span></span></div>
  <div class="clu-volt clu-f clu-low" hidden>${svg('', '0 0 14 16', IC_BOLT)}<span></span></div>
  <div class="clu-line clu-obdl clu-low" style="left:0;top:198px;width:110px" hidden></div>
  <div class="clu-odo clu-f clu-low" hidden></div>
  <div class="clu-fuel clu-f clu-low" hidden>${svg('', '0 0 13 14', IC_FUEL)}<div class="bar"><i></i></div><span></span></div>
</div>
<div class="clu-dots" hidden><i class="on"></i><i></i><i></i></div>`;
    host.appendChild(el);
    this.el = el;
    this.box = el.querySelector('.clu-box');
    this.mid = el.querySelector('.clu-mid');
    el.classList.toggle('big', big);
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
    // 用儀表自己的大小
    const W = this.el.clientWidth || this.host.clientWidth, full = this.el.clientHeight || this.host.clientHeight;
    // 上方幾格（車外溫度、水溫、機油壓力）的位置和大小固定用「扣掉 64px」算，跟以前有看板時一樣
    const H = full - (this.big ? 64 : ledReserve());
    if (!W || !H) return;
    const s = Math.min(W / W0, (H * 0.92) / H0);
    const ox = (W - W0 * s) / 2, oy = Math.max(0, (H - H0 * s) / 2 - H * 0.03);
    // Android：模塊一沒有電子看板，內容用到最底：左下（里程）、右下（電瓶・電壓・油量）靠到底邊，
    // 中間整組（圓弧、車速、檔位、速限、圖示）等比放大；放大到檔位快碰到右上的機油壓力為止
    let low = 0, k = 1, my = 0;
    if (this.big) {
      const hb = (full - oy) / s;                 // 可用高度（儀表內部座標）
      low = Math.max(0, hb - 230);
      const cy = Math.max(120, hb / 2 + 3);
      k = Math.max(1, Math.min(1.35, (cy - 70) / 68));
      my = cy - 120 * k;
    }
    const mx = 196 * (1 - k);
    const key = [s, ox, oy, low, k, my].map((v) => v.toFixed(3)).join('|');
    if (this.key === key) return;
    this.key = key;
    this.s = s; this.ox = ox; this.oy = oy;
    this.k = k; this.mx = mx; this.my = my;
    this.box.style.setProperty('--low', `${low.toFixed(1)}px`);
    this.mid.style.transform = k === 1 && !my ? '' : `translate(${mx.toFixed(1)}px, ${my.toFixed(1)}px) scale(${k.toFixed(4)})`;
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
  // 手機電量（讀不到就不顯示這一列）
  setBattery(p) {
    const b = this.el.querySelector('.clu-batt');
    if (p == null) { b.hidden = true; return; }
    b.hidden = false;
    const t = `${Math.round(p)}%`;
    const s = b.querySelector('.clu-pct');
    if (s.textContent !== t) s.textContent = t;
  }
  // OBD 資訊（只有 Android 接了 OBD 才會呼叫）：右上水溫＋機油壓力、電瓶下方電壓、左下總里程、右下油量條
  setObd(o) {
    const q = (c) => this.el.querySelector(c);
    const html = (el, h) => { if (el.innerHTML !== h) el.innerHTML = h; };
    this.el.querySelectorAll('.clu-obdl').forEach((x) => { x.hidden = false; });
    if (o.coolant != null) { const e = q('.clu-cool'); e.hidden = false; html(e.querySelector('span'), `${o.coolant}<small>℃</small>`); e.classList.toggle('warn', o.coolant >= 105); }
    if (o.oilP != null) { const e = q('.clu-oilp'); e.hidden = false; html(e.querySelector('span'), `${(o.oilP / 100).toFixed(1)}<small>bar</small>`); }
    if (o.volt != null) { const e = q('.clu-volt'); e.hidden = false; html(e.querySelector('span'), `${o.volt.toFixed(1)}<small>V</small>`); }
    if (o.odo != null) { const e = q('.clu-odo'); e.hidden = false; html(e, `${Number(o.odo).toLocaleString('en-US')}<small>km</small>`); }
    if (o.fuel != null) {
      const e = q('.clu-fuel'); e.hidden = false;
      const w = `${Math.max(0, Math.min(100, o.fuel))}%`;
      const bar = e.querySelector('.bar i'); if (bar.style.width !== w) bar.style.width = w;
      html(e.querySelector('span'), `${Math.round(o.fuel)}%`);
      e.classList.toggle('low', o.fuel <= 12);
    }
  }
  // 模塊頁點（1～3）；有 OBD 才顯示
  setDots(page, on) {
    const d = this.el.querySelector('.clu-dots');
    d.hidden = !on;
    d.querySelectorAll('i').forEach((x, i) => x.classList.toggle('on', i + 1 === page));
  }
  setOver(over) { this.el.classList.toggle('over', !!over); }
  setTemp(c) {
    if (c == null) { this.tempEl.hidden = true; return; }
    this.tempEl.hidden = false;
    const html = `${Math.round(c)}<small>℃</small>`;
    if (this.tempEl.innerHTML !== html) this.tempEl.innerHTML = html;
  }
  // 檔位切換：舊字往上滑出、新字從下滑入
  // g：P／R／N／D，或 OBD 的 D1～D8（D 加小字檔數）
  setGear(g) {
    if (g === this.gear) return;
    this.gear = g;
    const old = this.gearBox.querySelector('span:not(.out)');
    if (old) { old.classList.add('out'); setTimeout(() => old.remove(), 500); }
    const n = document.createElement('span');
    if (/^D\d+$/.test(g)) n.innerHTML = `D<sub>${g.slice(1)}</sub>`; else n.textContent = g;
    n.className = 'in';
    this.gearBox.appendChild(n);
    requestAnimationFrame(() => requestAnimationFrame(() => n.classList.remove('in')));
  }

  // ── 顯示／切換 ──
  // 目標（車道畫面右上角雙圓）位置換算成儀表內部座標的 transform
  flyTf(cx, cy, size, ex, ey, esz) {
    // 中間整組自己也有縮放（.clu-mid），一起算進去
    const s = this.s * this.k, ox = this.ox + this.mx * this.s, oy = this.oy + this.my * this.s;
    const tx = (cx - ox) / s - ex, ty = (cy - oy) / s - ey;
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

// ── 手機電量：Android Auto 車機畫面走原生介面；手機瀏覽器用 Battery API（iPhone Safari 沒有 → 不顯示）；每 30 秒更新 ──
export function watchBattery(onUpdate) {
  const nat = () => { try { const v = window.LaneNative?.battery?.(); return Number.isFinite(v) && v >= 0 ? v : null; } catch { return null; } };
  if (window.LaneNative?.battery) {
    const tick = () => onUpdate(nat());
    tick(); setInterval(tick, 30e3);
    return;
  }
  if (navigator.getBattery) {
    navigator.getBattery().then((b) => {
      const tick = () => onUpdate(Number.isFinite(b.level) ? b.level * 100 : null);
      tick();
      b.addEventListener('levelchange', tick);
      setInterval(tick, 60e3);
    }).catch(() => onUpdate(null));
    return;
  }
  onUpdate(null);
}

// ── 外面溫度：用手機位置查氣象（Open-Meteo，免金鑰），位置只取到小數 2 位（約 1 公里），每 10 分鐘更新 ──
const temp = { c: null, wx: null, at: 0, lat: null, lon: null, busy: false };
// 天氣代碼（WMO）→ 晴 sun／陰 cloud／雨 rain：0–1 晴、2–3 與霧 陰、毛毛雨／雨／陣雨／雷雨（或現在有降雨量）雨
function wxOf(code, rain) {
  if (rain > 0.05 || (code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95) return 'rain';
  if (code <= 1) return 'sun';
  return 'cloud';
}
/** 目前天氣（車道動畫的天空用）；還沒查到回傳 null */
export function currentWeather() { return temp.wx; }
export function outsideTemp(loc, onUpdate) {
  if (!loc || temp.busy) return temp.c;
  const now = Date.now();
  const moved = temp.lat == null || Math.abs(loc.lat - temp.lat) > 0.05 || Math.abs(loc.lon - temp.lon) > 0.05;
  if (now - temp.at < (moved ? 60e3 : 600e3)) return temp.c;
  temp.busy = true; temp.at = now;
  const la = loc.lat.toFixed(2), lo = loc.lon.toFixed(2);
  fetch(`https://api.open-meteo.com/v1/forecast?latitude=${la}&longitude=${lo}&current=temperature_2m,weather_code,precipitation`)
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      const c = j?.current?.temperature_2m;
      const wc = j?.current?.weather_code, rain = j?.current?.precipitation;
      if (Number.isFinite(wc)) temp.wx = wxOf(wc, rain);
      if (Number.isFinite(c)) { temp.c = c; temp.lat = loc.lat; temp.lon = loc.lon; onUpdate?.(c); }
    })
    .catch(() => {})
    .finally(() => { temp.busy = false; });
  return temp.c;
}
