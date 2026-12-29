// OBD 車速（每秒約 1 筆、但幾乎沒有延遲）→ 校正成「儀表板顯示的車速」
// Android Auto 給的車速跟儀表板一致，但每秒才 1 筆又慢半秒以上，起步加速時會落後好幾 km/h。
// 作法：定速時兩邊比對，學出「儀表 ÷ OBD」的比例；學到之後時速錶就改用 OBD 車速 × 比例。
const KEY = 'obd-speed-ratio';
const MIN_N = 3;                 // 至少比對過 3 次才敢用
export class ObdSpeed {
  constructor(store = localStorage) {
    this.store = store; this.k = 1; this.n = 0; this.hist = []; this.sn = null; this.at = -1e9; this.v = null; this.bad = 0;
    try { const s = JSON.parse(store.getItem(KEY) || 'null'); if (s && s.k > 0.9 && s.k < 1.12) { this.k = s.k; this.n = Math.max(0, +s.n || 0); } } catch { /* 沒存過 */ }
  }
  /** 新的 OBD 車速；同一筆重複送來回 false */
  push(kmh, sn, now) {
    if (!(kmh >= 0) || sn == null || sn === this.sn) return false;
    this.sn = sn; this.v = kmh; this.at = now;
    this.hist.push({ t: now, v: kmh });
    while (this.hist.length && now - this.hist[0].t > 3200) this.hist.shift();
    return true;
  }
  /** Android Auto 的儀表車速：定速時拿來校正 */
  learn(dash, now) {
    const h = this.hist;
    if (now - this.at > 1100 || h.length < 3 || h[h.length - 1].t - h[0].t < 1700) return;
    const vs = h.map((x) => x.v), lo = Math.min(...vs), hi = Math.max(...vs);
    if (hi - lo > 1 || lo < 30) return;                         // 只在 30 km/h 以上、車速穩定時比對
    const r = dash / (vs.reduce((a, b) => a + b, 0) / vs.length);
    if (r < 0.9 || r > 1.12) { this.bad = Math.min(6, this.bad + 1); return; }   // 差太多：其中一邊有問題，不學
    this.bad = Math.max(0, this.bad - 1);
    this.n++;
    this.k += (r - this.k) * Math.max(0.05, 1 / this.n);
    if (this.n <= MIN_N || this.n % 20 === 0) { try { this.store.setItem(KEY, JSON.stringify({ k: +this.k.toFixed(4), n: Math.min(this.n, 40) })); } catch { /* ignore */ } }
  }
  /** 現在可以用的車速（儀表刻度）；不能用回 null（退回 Android Auto 車速） */
  now(now) {
    if (this.n < MIN_N || this.bad >= 3 || now - this.at > 1700) return null;
    return { v: this.v * this.k, t: this.at };
  }
}
