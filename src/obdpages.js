// 左側模塊二、三（需要 OBD；只有 Android 接了 OBD 接收器才會出現）
// - 模塊二：3×4 數據格（機油壽命、電瓶電壓、電瓶電量、進氣壓力、節氣門、引擎負載、瞬間油耗、空燃比、變速箱溫度、轉速、增壓、車速）
// - 模塊三：左邊大的增壓錶（超過 1 bar 圓點閃紅），右邊由上到下：變速箱油溫、水溫、轉速、車速
// 跟儀表板一樣用 391×242 的設計尺寸，等比縮放到左側區塊
const W0 = 391, H0 = 242;
const NS = 'http://www.w3.org/2000/svg';

// 增壓錶：-1.0 ～ 2.0 bar，240° 弧（左下 -120° 到右下 +120°）
const GCX = 100, GCY = 104, GR = 84, BMIN = -1, BMAX = 2, AMIN = -125, AMAX = 125;
const ang = (v) => AMIN + ((Math.max(BMIN, Math.min(BMAX, v)) - BMIN) / (BMAX - BMIN)) * (AMAX - AMIN);
const pt = (a, r) => [GCX + r * Math.sin((a * Math.PI) / 180), GCY - r * Math.cos((a * Math.PI) / 180)];
const f1 = (n) => n.toFixed(1);
const arc = (a, b, r) => { const [x0, y0] = pt(a, r), [x1, y1] = pt(b, r); return `M${f1(x0)} ${f1(y0)} A${r} ${r} 0 ${b - a > 180 ? 1 : 0} 1 ${f1(x1)} ${f1(y1)}`; };

function gaugeSvg() {
  let ticks = '', labels = '';
  for (let v = BMIN; v <= BMAX + 1e-6; v += 0.1) {
    const major = Math.abs(v * 2 - Math.round(v * 2)) < 1e-6;
    const a = ang(v), [x0, y0] = pt(a, GR - (major ? 11 : 6)), [x1, y1] = pt(a, GR);
    ticks += `<line x1="${f1(x0)}" y1="${f1(y0)}" x2="${f1(x1)}" y2="${f1(y1)}" class="${major ? 'mj' : 'mn'}"/>`;
    if (major) { const [lx, ly] = pt(a, GR - 22); labels += `<text x="${f1(lx)}" y="${f1(ly + 4)}">${(Math.round(v * 10) / 10).toFixed(1).replace('.0', '')}</text>`; }
  }
  return `<defs>
  <linearGradient id="obG" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#dff3ff"/><stop offset=".5" stop-color="#63b9ff"/><stop offset="1" stop-color="#2f78e6"/></linearGradient>
  <filter id="obGl" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  <radialGradient id="obFace" cx="50%" cy="45%" r="60%"><stop offset="0" stop-color="#0e2c58"/><stop offset="1" stop-color="#030b1c"/></radialGradient>
 </defs>
 <circle cx="${GCX}" cy="${GCY}" r="${GR + 8}" fill="url(#obFace)" stroke="#1e4f98" stroke-width="1.5"/>
 <path d="${arc(AMIN, AMAX, GR + 3)}" stroke="#1e4f98" stroke-width="3" fill="none" opacity=".6"/>
 <path class="ob-boostarc" d="${arc(ang(0), AMAX, GR + 3)}" pathLength="1" stroke="url(#obG)" stroke-width="3" fill="none" filter="url(#obGl)" stroke-dasharray="0 1"/>
 <path d="${arc(ang(1), AMAX, GR + 3)}" stroke="#e2574f" stroke-width="3" fill="none" opacity=".75"/>
 <g class="ob-ticks">${ticks}</g><g class="ob-lbl">${labels}</g>
 <text class="ob-unit" x="${GCX}" y="${GCY - 30}">BOOST bar</text>
 <g class="ob-needle"><path d="M${GCX - 2.2} ${GCY} L${GCX} ${GCY - GR + 6} L${GCX + 2.2} ${GCY}z" fill="#f2f8ff" filter="url(#obGl)"/></g>
 <circle cx="${GCX}" cy="${GCY}" r="7" fill="#0b1a33" stroke="#63b9ff" stroke-width="1.5"/>
 <circle class="ob-dot" cx="${GCX}" cy="${GCY + 36}" r="4.5"/>
 <text class="ob-bval" x="${GCX}" y="${GCY + 62}">0.00</text>`;
}

const CELLS = [
  ['oil', '機油壽命', '%'], ['volt', '電瓶電壓', 'V'], ['soc', '電瓶電量', '%'],
  ['map', '進氣壓力', 'kPa'], ['thr', '節氣門', '%'], ['load', '引擎負載', '%'],
  ['fuel', '瞬間油耗', 'L/h'], ['afr', '空燃比', ''], ['trans', '變速箱溫度', '℃'],
  ['rpm', '轉速', 'rpm'], ['boost', '渦輪增壓', 'bar'], ['spd', '車速', 'km/h'],
];

// 接了 OBD 時，底部預留電子看板的高度（背景照樣鋪滿到底，只有內容往上縮）
const ledReserve = () => (document.body.classList.contains('obd-res') ? parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ledres')) || 64 : 0);

export class ObdPages {
  constructor(host) {
    this.host = host;
    const el = document.createElement('div');
    el.className = 'obdp';
    el.hidden = true;
    el.innerHTML = `<div class="obdp-bg"></div><div class="obdp-box">
  <div class="obdp-p p2">${CELLS.map(([k, l, u]) => `<div class="ob-cell" data-k="${k}"><span class="l">${l}</span><b>–</b><span class="u">${u}</span></div>`).join('')}</div>
  <div class="obdp-p p3"><svg class="ob-gauge" viewBox="0 0 200 200">${gaugeSvg()}</svg>
    <div class="ob-rows">${[['trans', '變速箱油溫', '℃'], ['cool', '水溫', '℃'], ['rpm', '轉速', 'rpm'], ['spd', '車速', 'km/h']].map(([k, l, u]) => `<div class="ob-row" data-k="${k}"><span class="l">${l}</span><b>–</b><span class="u">${u}</span></div>`).join('')}</div>
  </div>
</div>
<div class="obdp-dots"><i></i><i></i><i></i></div>`;
    host.appendChild(el);
    this.el = el;
    this.box = el.querySelector('.obdp-box');
    this.needle = el.querySelector('.ob-needle');
    this.barc = el.querySelector('.ob-boostarc');
    this.dot = el.querySelector('.ob-dot');
    this.bval = el.querySelector('.ob-bval');
    this.page = 1;
    this.boost = 0; this.boostShown = 0;
    if (window.ResizeObserver) new ResizeObserver(() => this.layout()).observe(host);
  }

  layout() {
    const W = this.el.clientWidth || this.host.clientWidth, H = (this.el.clientHeight || this.host.clientHeight) - ledReserve();
    if (!W || !H) return;
    const s = Math.min(W / W0, H / H0);
    const ox = (W - W0 * s) / 2, oy = (H - H0 * s) / 2;
    this.box.style.transform = `translate(${ox.toFixed(1)}px, ${oy.toFixed(1)}px) scale(${s.toFixed(4)})`;
  }

  // 換模塊的滑動動畫（往上滑走、下一個從下面滑上來；0.45 秒）
  //  clu：模塊一（儀表）的元素
  slide(from, to, clu) {
    const T = { duration: 450, easing: 'cubic-bezier(.3,0,.2,1)' };
    const outK = [{ transform: 'translateY(0)', opacity: 1 }, { transform: 'translateY(-38%)', opacity: 0 }];
    const inK = [{ transform: 'translateY(100%)' }, { transform: 'translateY(0)' }];
    if (!this.el.animate) { this.show(to, true); return; }
    if (from === 1) {                       // 儀表 → 模塊二／三：儀表往上走，新的從下面上來
      this.show(to, true);
      const o = clu.animate(outK, { ...T, fill: 'forwards' });
      this.el.animate(inK, T);
      o.onfinish = () => o.cancel();        // 儀表已被蓋住，動畫結束就還原位置
    } else if (to === 1) {                  // 模塊三 → 儀表：模塊往上走，儀表從下面上來
      const o = this.el.animate(outK, { ...T, fill: 'forwards' });
      clu.animate(inK, T);
      o.onfinish = () => { this.show(1, true); o.cancel(); };   // 先隱藏再還原，不會閃一下
    } else {                                // 模塊二 ↔ 三：內容往上走，換頁，再從下面上來
      const o = this.box.animate([{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: '0 -40px' }], { duration: 200, easing: 'ease-in', fill: 'forwards' });
      o.onfinish = () => {
        this.show(to, true); o.cancel();
        this.box.animate([{ opacity: 0, translate: '0 60px' }, { opacity: 1, translate: '0 0' }], { duration: 260, easing: 'cubic-bezier(.2,0,.2,1)' });
      };
    }
  }

  // page：1＝原本的儀表（這裡隱藏）、2＝數據格、3＝增壓錶；show＝現在是不是平面道路的儀表畫面
  show(page, visible) {
    this.page = page;
    const on = visible && page > 1;
    if (this.el.hidden === on) { this.el.hidden = !on; if (on) this.layout(); }
    this.el.dataset.page = String(page);
    this.el.querySelectorAll('.obdp-dots i').forEach((d, i) => d.classList.toggle('on', i + 1 === page));
    if (on && !this.raf) this.anim();
  }

  // 寫一格：值沒變就不動 DOM
  set(sel, v) {
    const b = this.el.querySelector(sel);
    if (b && b.textContent !== v) b.textContent = v;
  }

  update(o, kmh) {
    const n = (v, d = 0) => (v == null || Number.isNaN(v) ? '–' : Number(v).toFixed(d));
    const boost = o.map != null ? (o.map - (o.baro ?? 101)) / 100 : null;
    if (boost != null) this.boost = boost;
    const spd = kmh != null ? kmh : o.speed;
    // 瞬間油耗：開起來用「每百公里幾公升」，停著用「每小時幾公升」
    let fuel = o.fuelRate, fu = 'L/h';
    if (fuel != null && spd != null && spd > 5) { fuel = (fuel / spd) * 100; fu = 'L/100km'; }
    const vals = {
      oil: n(o.oilLife), volt: n(o.volt, 1), soc: n(o.soc), map: n(o.map), thr: n(o.throttle), load: n(o.load),
      fuel: n(fuel, 1), afr: o.lambda != null ? (o.lambda * 14.7).toFixed(1) : '–', trans: n(o.trans), rpm: n(o.rpm),
      boost: boost != null ? (boost >= 0 ? '+' : '') + boost.toFixed(2) : '–', spd: n(spd),
    };
    for (const k in vals) this.set(`.p2 [data-k="${k}"] b`, vals[k]);
    this.set('.p2 [data-k="fuel"] .u', fu);
    this.set('.p3 [data-k="trans"] b', vals.trans);
    this.set('.p3 [data-k="cool"] b', n(o.coolant));
    this.set('.p3 [data-k="rpm"] b', vals.rpm);
    this.set('.p3 [data-k="spd"] b', vals.spd);
    // 警示色：水溫 ≥ 105、變速箱 ≥ 110、電壓 < 12
    this.el.querySelector('.p3 [data-k="cool"]').classList.toggle('warn', o.coolant >= 105);
    this.el.querySelector('.p3 [data-k="trans"]').classList.toggle('warn', o.trans >= 110);
    this.el.querySelector('.p2 [data-k="volt"]').classList.toggle('warn', o.volt != null && o.volt < 12);
  }

  // 增壓指針：OBD 大約每秒一筆 → 指針平滑追上（每格畫面靠近一點），超過 1 bar 圓點閃紅
  anim() {
    let last = performance.now();
    const step = (t) => {
      if (this.el.hidden || this.page !== 3) { this.raf = 0; return; }
      const dt = Math.min(0.1, (t - last) / 1000); last = t;
      this.boostShown += (this.boost - this.boostShown) * (1 - Math.exp(-dt / 0.25));
      const v = this.boostShown;
      this.needle.setAttribute('transform', `rotate(${ang(v).toFixed(2)} ${GCX} ${GCY})`);
      const f = Math.max(0, (Math.min(BMAX, v) - 0) / BMAX);
      this.barc.setAttribute('stroke-dasharray', `${f < 0.005 ? 0 : f.toFixed(3)} 1`);
      const txt = (v >= 0 ? '+' : '') + v.toFixed(2);
      if (this.bval.textContent !== txt) this.bval.textContent = txt;
      this.dot.classList.toggle('hot', this.boost > 1);
      this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }
}
