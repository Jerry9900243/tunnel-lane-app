// 寫實隧道車道渲染器（Canvas 2D 透視投影）
// - 隧道拱形斷面、磁磚牆面、照明燈、車道線（雪隧為雙白實線：禁止變換車道）
// - 每條車道車輛依「該車道平均車速」實際速度前進，壅塞時車距變短、亮煞車燈
// - camera 模式：加上監視器時間戳、雜訊、暗角，模擬 CCTV 畫面

const LANE_W = 3.6;
const SHOULDER = 1.1;
const WALL_H = 4.6;
const ARCH_H = 3.2;
const Z_NEAR = 3;
const Z_FAR = 230;
const CAR_COLORS = ['#e8e8e6', '#f4f4f2', '#b9bcc0', '#8d9196', '#2a2c30', '#141517', '#7a1d1d', '#1f3d6b', '#5b6670', '#c8c0ae'];

export class TunnelRenderer {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{lanes:number[], levels:Function, noLaneChange:boolean, recommendLane:number|null, camera?:boolean, camLabel?:string, laneNames?:string[]}} opts
   */
  constructor(canvas, opts) {
    this.c = canvas;
    this.ctx = canvas.getContext('2d');
    this.opts = { camera: false, ...opts };
    this.cars = [];
    this.running = false;
    this.last = 0;
    this.seed = 1;
    this.setLanes(opts.lanes);
    this.resize();
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
  }

  rand() { this.seed = (this.seed * 16807) % 2147483647; return (this.seed - 1) / 2147483646; }

  setLanes(speeds, recommendLane = this.opts.recommendLane) {
    this.raw = speeds;
    this.speeds = speeds.map((s) => (s == null ? 60 : s));
    this.opts.recommendLane = recommendLane;
    const n = this.speeds.length;
    if (!this.cars.length || this.cars.length !== n) {
      this.cars = this.speeds.map(() => []);
      // 預先填滿車輛
      for (let i = 0; i < n; i++) {
        let z = Z_NEAR - 6;
        while (z < Z_FAR) { this.cars[i].push(this.makeCar(i, z)); z += this.gap(i) * (0.8 + this.rand() * 0.6); }
      }
    }
  }

  gap(i) {
    const v = this.speeds[i];
    return Math.max(9, v * 0.75 + 6); // m：慢 → 車距短
  }

  makeCar(lane, z) {
    const r = this.rand();
    const type = r < 0.1 ? 'bus' : r < 0.2 ? 'truck' : r < 0.45 ? 'suv' : 'car';
    const dims = { car: [1.8, 1.45, 4.5], suv: [1.9, 1.75, 4.7], truck: [2.4, 3.2, 8], bus: [2.5, 3.4, 12] }[type];
    return {
      z, type, w: dims[0], h: dims[1], len: dims[2],
      color: type === 'bus' ? (this.rand() < 0.5 ? '#2f6db5' : '#d9d4c7') : type === 'truck' ? '#dedfe0' : CAR_COLORS[Math.floor(this.rand() * CAR_COLORS.length)],
      jitter: (this.rand() - 0.5) * 0.5,
      vf: 0.93 + this.rand() * 0.14,
    };
  }

  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const r = this.c.getBoundingClientRect();
    this.W = Math.max(200, r.width);
    this.H = Math.max(120, r.height);
    this.c.width = this.W * dpr;
    this.c.height = this.H * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.f = this.W * 0.62;
    this.cx = this.W / 2;
    this.hy = this.H * (this.opts.camera ? 0.36 : 0.40);
    this.camY = this.opts.camera ? 6.2 : 4.4;
    this.noise = null;
  }

  // 世界座標 → 螢幕
  P(x, y, z) { return [this.cx + (x * this.f) / z, this.hy + ((this.camY - y) * this.f) / z]; }

  start() {
    if (this.running) return;
    this.running = true;
    // maxFps：車機上限制每秒張數，省下 CPU 給地圖與觸控；頁面看不到時（paused / 背景）不畫
    const minGap = !!this.opts.maxFps;
    const loop = (t) => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);
      if (this.paused || document.hidden) { this.last = 0; return; }
      // 用固定的時間格對齊（和地圖動畫在同一個畫面更新，不會各畫各的變成兩倍重繪）
      if (minGap) { const idx = Math.floor((t * this.opts.maxFps) / 1000); if (idx === this.slot) return; this.slot = idx; }
      const dt = this.last ? Math.min(0.1, (t - this.last) / 1000) : 0;
      this.last = t;
      this.step(dt);
      this.draw(t);
    };
    this.raf = requestAnimationFrame(loop);
  }
  pause(on) { this.paused = !!on; }
  stop() { this.running = false; cancelAnimationFrame(this.raf); window.removeEventListener('resize', this._onResize); }

  step(dt) {
    this.speeds.forEach((v, i) => {
      const list = this.cars[i];
      const ms = v / 3.6;
      // 由遠到近排序；前車限制後車
      list.sort((a, b) => b.z - a.z);
      for (let k = 0; k < list.length; k++) {
        const car = list[k];
        let nz = car.z + ms * car.vf * dt;
        if (k > 0) nz = Math.min(nz, list[k - 1].z - list[k - 1].len - 2.5);
        car.braking = nz - car.z < ms * 0.85 * dt || v < 35;
        car.z = Math.max(car.z, nz);
      }
      while (list.length && list[0].z > Z_FAR + 20) list.shift();
      const nearest = list[list.length - 1];
      if (!nearest || nearest.z > Z_NEAR - 6 + this.gap(i)) list.push(this.makeCar(i, Z_NEAR - 10));
    });
  }

  laneX(i) {
    const n = this.speeds.length;
    return -((n * LANE_W) / 2) + LANE_W * (i + 0.5);
  }

  draw(t) {
    const { ctx, W, H } = this;
    const n = this.speeds.length;
    const halfRoad = (n * LANE_W) / 2 + SHOULDER;
    ctx.clearRect(0, 0, W, H);

    const open = !!this.opts.openRoad;
    if (open) this.drawOpenScene(halfRoad, n);
    else {
      // 遠端出口光
      const [ex, ey] = this.P(0, 2.5, Z_FAR);
      const g0 = ctx.createRadialGradient(ex, ey, 1, ex, ey, W * 0.25);
      g0.addColorStop(0, '#fff7da'); g0.addColorStop(0.08, '#7a6a45'); g0.addColorStop(1, '#0b0a08');
      ctx.fillStyle = g0; ctx.fillRect(0, 0, W, H);

      // 隧道斷面（牆 + 拱）點
      const prof = [];
      prof.push([-halfRoad - 0.8, 0]);
      prof.push([-halfRoad - 0.8, WALL_H]);
      for (let a = 1; a < 12; a++) {
        const th = Math.PI - (a / 12) * Math.PI;
        prof.push([Math.cos(th) * (halfRoad + 0.8), WALL_H + Math.sin(th) * ARCH_H]);
      }
      prof.push([halfRoad + 0.8, WALL_H]);
      prof.push([halfRoad + 0.8, 0]);

      // 由遠而近畫環段
      const slab = 6;
      for (let z = Z_FAR; z > Z_NEAR; z -= slab) {
        const z0 = Math.max(Z_NEAR, z - slab), z1 = z;
        const fog = Math.min(1, (z0 - Z_NEAR) / (Z_FAR * 0.9));
        const ringIdx = Math.round(z / slab);
        // 牆與拱面
        for (let k = 0; k < prof.length - 1; k++) {
          const [xa, ya] = prof[k], [xb, yb] = prof[k + 1];
          const midY = (ya + yb) / 2;
          let base;
          if (midY < 0.9) base = [120, 118, 110]; // 側溝/路緣
          else if (midY < 3.2) base = ringIdx % 2 ? [205, 203, 192] : [196, 194, 184]; // 白色磁磚
          else if (midY < WALL_H + 0.3) base = [120, 117, 108];
          else base = [70, 68, 63]; // 拱頂混凝土
          const shade = 0.55 + 0.45 * Math.abs(Math.cos((k / (prof.length - 1)) * Math.PI));
          const fogC = [26, 23, 17];
          const col = base.map((c, j) => Math.round(c * shade * (1 - fog) + fogC[j] * fog));
          this.quad([xa, ya, z0], [xb, yb, z0], [xb, yb, z1], [xa, ya, z1], `rgb(${col})`);
        }
        // 環縫
        ctx.strokeStyle = `rgba(0,0,0,${0.25 * (1 - fog)})`; ctx.lineWidth = 1;
        ctx.beginPath();
        prof.forEach(([x, y], k) => { const [sx, sy] = this.P(x, y, z1); k ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
        ctx.stroke();

        // 路面
        const asph = Math.round(52 * (1 - fog) + 20 * fog);
        this.quad([-halfRoad - 0.8, 0, z0], [halfRoad + 0.8, 0, z0], [halfRoad + 0.8, 0, z1], [-halfRoad - 0.8, 0, z1], `rgb(${asph},${asph - 1},${asph - 3})`);
        // 輪跡較亮（使用痕跡）
        for (let i = 0; i < n; i++) {
          const lx = this.laneX(i);
          for (const off of [-0.9, 0.9]) {
            this.quad([lx + off - 0.35, 0, z0], [lx + off + 0.35, 0, z0], [lx + off + 0.35, 0, z1], [lx + off - 0.35, 0, z1], `rgba(90,90,88,${0.35 * (1 - fog)})`);
          }
        }
      }

    }

    // 車道建議 / 等級染色
    for (let i = 0; i < n; i++) {
      const lv = this.opts.levels(this.raw[i]);
      const lx = this.laneX(i);
      if (!this.opts.camera && lv) {
        const g = 1 - 0.0;
        this.quad([lx - LANE_W / 2 + 0.2, 0.01, Z_NEAR], [lx + LANE_W / 2 - 0.2, 0.01, Z_NEAR], [lx + LANE_W / 2 - 0.2, 0.01, 70], [lx - LANE_W / 2 + 0.2, 0.01, 70], hexA(lv.color, 0.16 * g));
      }
    }

    // 車道線
    const lineCol = 'rgba(236,236,230,0.92)';
    for (let i = 0; i <= n; i++) {
      const x = -((n * LANE_W) / 2) + LANE_W * i;
      const edge = i === 0 || i === n;
      if (edge) {
        this.line(x + (i === 0 ? -0.1 : 0.1), lineCol, 0.15, false);
      } else if (this.opts.noLaneChange) {
        this.line(x - 0.12, lineCol, 0.12, false);
        this.line(x + 0.12, lineCol, 0.12, false);
      } else {
        this.line(x, lineCol, 0.12, true);
      }
    }

    // 建議車道箭頭
    const rec = this.opts.recommendLane;
    if (rec != null && rec < n && !this.opts.camera) {
      const lx = this.laneX(rec);
      for (const z0 of [9, 20, 34]) this.arrow(lx, z0, 'rgba(74,222,128,0.85)');
    }

    if (open) this.drawRoadside(halfRoad);
    else {
      // 照明燈（兩側上方）
      for (let z = Z_FAR; z > Z_NEAR + 2; z -= 12) {
        const fog = Math.min(1, z / Z_FAR);
        for (const side of [-1, 1]) {
          const x = side * (halfRoad + 0.5), y = WALL_H + 0.9;
          const [sx, sy] = this.P(x, y, z);
          const s = Math.max(1, (1.6 * this.f) / z);
          const gl = ctx.createRadialGradient(sx, sy, 0, sx, sy, s * 2.4);
          gl.addColorStop(0, `rgba(255,246,214,${0.95 - fog * 0.4})`);
          gl.addColorStop(0.3, `rgba(255,214,140,${0.35 - fog * 0.2})`);
          gl.addColorStop(1, 'rgba(255,200,120,0)');
          ctx.fillStyle = gl; ctx.fillRect(sx - s * 2.4, sy - s * 2.4, s * 4.8, s * 4.8);
          ctx.fillStyle = '#fffbe9'; ctx.fillRect(sx - s * 0.5, sy - s * 0.12, s, s * 0.24);
        }
      }
      // 緊急出口 / 避難指示（綠燈箱）
      for (let z = 40; z < Z_FAR; z += 90) {
        const x = -(halfRoad + 0.75);
        this.quad([x, 1.6, z], [x, 2.2, z], [x, 2.2, z + 1.2], [x, 1.6, z + 1.2], 'rgba(34,197,94,0.9)');
      }

    }

    // 車輛（由遠而近）
    const all = [];
    this.cars.forEach((list, i) => list.forEach((c) => all.push([i, c])));
    all.sort((a, b) => b[1].z - a[1].z);
    for (const [i, car] of all) {
      if (car.z < Z_NEAR + 1 || car.z > Z_FAR) continue;
      this.drawCar(this.laneX(i) + car.jitter, car);
    }

    // 近處車道速度標籤
    if (!this.opts.camera) this.drawLaneLabels();
    else this.drawCameraOverlay(t);
  }

  // ── 開放道路（一般國道路段）：天空、遠山、草地、路面 ──
  drawOpenScene(halfRoad, n) {
    const { ctx, W, H } = this;
    const hr = new Date().getHours();
    const night = hr < 6 || hr >= 18;
    const sky = ctx.createLinearGradient(0, 0, 0, this.hy);
    if (night) { sky.addColorStop(0, '#05070f'); sky.addColorStop(1, '#1b2338'); }
    else { sky.addColorStop(0, '#5b9bd5'); sky.addColorStop(1, '#cfe3f1'); }
    ctx.fillStyle = sky; ctx.fillRect(0, 0, W, this.hy + 1);
    // 遠山
    ctx.fillStyle = night ? '#111827' : '#7f9a86';
    ctx.beginPath(); ctx.moveTo(0, this.hy);
    for (let x = 0; x <= W; x += W / 24) ctx.lineTo(x, this.hy - (Math.sin(x / W * 7 + 1.3) * 0.5 + Math.sin(x / W * 17) * 0.25 + 0.8) * H * 0.06);
    ctx.lineTo(W, this.hy); ctx.closePath(); ctx.fill();
    // 地面（草地）
    const gr = ctx.createLinearGradient(0, this.hy, 0, H);
    gr.addColorStop(0, night ? '#151b14' : '#9fb38a'); gr.addColorStop(1, night ? '#0c100b' : '#4f6b3a');
    ctx.fillStyle = gr; ctx.fillRect(0, this.hy, W, H - this.hy);
    // 路面（由遠而近，遠處偏霧色）
    const slab = 10;
    for (let z = Z_FAR; z > Z_NEAR; z -= slab) {
      const z0 = Math.max(Z_NEAR, z - slab), z1 = z;
      const fog = Math.min(1, (z0 - Z_NEAR) / Z_FAR);
      const base = night ? 34 : 78, haze = night ? 30 : 150;
      const c = Math.round(base * (1 - fog) + haze * fog);
      this.quad([-halfRoad - 1.2, 0, z0], [halfRoad + 1.4, 0, z0], [halfRoad + 1.4, 0, z1], [-halfRoad - 1.2, 0, z1], `rgb(${c},${c},${c + 2})`);
      for (let i = 0; i < n; i++) {
        const lx = this.laneX(i);
        for (const off of [-0.9, 0.9]) this.quad([lx + off - 0.35, 0, z0], [lx + off + 0.35, 0, z0], [lx + off + 0.35, 0, z1], [lx + off - 0.35, 0, z1], `rgba(0,0,0,${0.12 * (1 - fog)})`);
      }
    }
  }

  // 中央紐澤西護欄、路側鋼板護欄、路燈
  drawRoadside(halfRoad) {
    const night = (() => { const h = new Date().getHours(); return h < 6 || h >= 18; })();
    const mx = -halfRoad - 1.2;
    for (let z = Z_FAR; z > Z_NEAR; z -= 8) {
      const z0 = Math.max(Z_NEAR, z - 8);
      const fog = Math.min(1, z0 / Z_FAR);
      const k = (v) => Math.round(v * (1 - fog * 0.6) + (night ? 20 : 170) * fog * 0.6);
      this.quad([mx, 0, z0], [mx + 0.25, 0.9, z0], [mx + 0.25, 0.9, z], [mx, 0, z], `rgb(${k(night ? 70 : 185)},${k(night ? 70 : 183)},${k(night ? 68 : 176)})`);
      this.quad([mx + 0.25, 0.9, z0], [mx - 0.2, 0.9, z0], [mx - 0.2, 0.9, z], [mx + 0.25, 0.9, z], `rgb(${k(night ? 90 : 210)},${k(night ? 90 : 208)},${k(night ? 88 : 200)})`);
      const gx = halfRoad + 1.3;
      this.quad([gx, 0.55, z0], [gx, 0.85, z0], [gx, 0.85, z], [gx, 0.55, z], `rgb(${k(night ? 80 : 170)},${k(night ? 82 : 175)},${k(night ? 86 : 180)})`);
    }
    // 護欄立柱
    const gx = halfRoad + 1.35;
    for (let z = Z_FAR - (Z_FAR % 4); z > Z_NEAR; z -= 4) this.quad([gx, 0, z], [gx, 0.8, z], [gx, 0.8, z + 0.25], [gx, 0, z + 0.25], night ? '#3a3d42' : '#6b7077');
    // 路燈
    const { ctx } = this;
    for (let z = Z_FAR - (Z_FAR % 45); z > Z_NEAR + 2; z -= 45) {
      const x = halfRoad + 1.8;
      const [bx, by] = this.P(x, 0, z), [tx, ty] = this.P(x, 10, z), [ax, ay] = this.P(x - 2.2, 10, z);
      ctx.strokeStyle = night ? '#4b5563' : '#8a9099'; ctx.lineWidth = Math.max(1, (0.25 * this.f) / z);
      ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(tx, ty); ctx.lineTo(ax, ay); ctx.stroke();
      if (night) {
        const r = Math.max(3, (2.5 * this.f) / z);
        const gl = ctx.createRadialGradient(ax, ay, 0, ax, ay, r);
        gl.addColorStop(0, 'rgba(255,236,190,0.95)'); gl.addColorStop(1, 'rgba(255,220,150,0)');
        ctx.fillStyle = gl; ctx.fillRect(ax - r, ay - r, r * 2, r * 2);
      }
    }
  }

  line(x, col, w, dashed) {
    if (!dashed) return this.quad([x - w / 2, 0.01, Z_NEAR], [x + w / 2, 0.01, Z_NEAR], [x + w / 2, 0.01, Z_FAR], [x - w / 2, 0.01, Z_FAR], col);
    for (let z = Z_NEAR - (Z_NEAR % 10); z < Z_FAR; z += 10) {
      this.quad([x - w / 2, 0.01, Math.max(Z_NEAR, z)], [x + w / 2, 0.01, Math.max(Z_NEAR, z)], [x + w / 2, 0.01, z + 4], [x - w / 2, 0.01, z + 4], col);
    }
  }

  arrow(x, z, col) {
    const pts = [[x - 0.25, z], [x + 0.25, z], [x + 0.25, z + 2.5], [x + 0.7, z + 2.5], [x, z + 4.5], [x - 0.7, z + 2.5], [x - 0.25, z + 2.5]];
    const { ctx } = this;
    ctx.beginPath();
    pts.forEach(([px, pz], k) => { const [sx, sy] = this.P(px, 0.02, pz); k ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
    ctx.closePath(); ctx.fillStyle = col; ctx.fill();
  }

  quad(a, b, c, d, fill) {
    const { ctx } = this;
    ctx.beginPath();
    let p = this.P(...a); ctx.moveTo(p[0], p[1]);
    p = this.P(...b); ctx.lineTo(p[0], p[1]);
    p = this.P(...c); ctx.lineTo(p[0], p[1]);
    p = this.P(...d); ctx.lineTo(p[0], p[1]);
    ctx.closePath(); ctx.fillStyle = fill; ctx.fill();
  }

  drawCar(x, car) {
    const { ctx } = this;
    const zb = car.z, zf = car.z + car.len; // 車尾朝向鏡頭
    const hw = car.w / 2, h = car.h;
    const fog = Math.min(0.85, zb / Z_FAR);
    const col = mix(car.color, '#1a1712', fog);
    const dark = mix(shade(car.color, 0.55), '#1a1712', fog);
    // 陰影
    this.quad([x - hw - 0.2, 0.02, zb - 0.3], [x + hw + 0.2, 0.02, zb - 0.3], [x + hw + 0.2, 0.02, zf], [x - hw - 0.2, 0.02, zf], 'rgba(0,0,0,0.45)');
    // 側面（靠鏡頭中線那側較易看見）
    const sideX = x > 0 ? x - hw : x + hw;
    this.quad([sideX, 0.3, zb], [sideX, h, zb], [sideX, h, zf], [sideX, 0.3, zf], dark);
    // 車頂
    const roofIn = car.type === 'car' || car.type === 'suv' ? 0.18 : 0;
    this.quad([x - hw + roofIn, h, zb + 0.9], [x + hw - roofIn, h, zb + 0.9], [x + hw - roofIn, h, zf - 0.6], [x - hw + roofIn, h, zf - 0.6], shade(col, 1.12));
    // 車尾
    const [l, tp] = this.P(x - hw, h, zb);
    const [r, bt] = this.P(x + hw, 0.3, zb);
    const w = r - l, hh = bt - tp;
    if (w < 0.6) return;
    ctx.fillStyle = col;
    roundRect(ctx, l, tp, w, hh, Math.min(4, w * 0.08)); ctx.fill();
    // 後擋玻璃
    if (car.type === 'car' || car.type === 'suv') {
      ctx.fillStyle = mix('#1c242c', '#1a1712', fog * 0.6);
      roundRect(ctx, l + w * 0.12, tp + hh * 0.06, w * 0.76, hh * 0.36, Math.min(3, w * 0.05)); ctx.fill();
    } else if (car.type === 'bus') {
      ctx.fillStyle = mix('#1c242c', '#1a1712', fog * 0.6);
      ctx.fillRect(l + w * 0.08, tp + hh * 0.08, w * 0.84, hh * 0.3);
    } else {
      ctx.strokeStyle = 'rgba(0,0,0,0.25)'; ctx.lineWidth = Math.max(0.5, w * 0.01);
      for (let k = 1; k < 4; k++) { ctx.beginPath(); ctx.moveTo(l + (w * k) / 4, tp + 2); ctx.lineTo(l + (w * k) / 4, bt - 2); ctx.stroke(); }
    }
    // 保險桿 / 車牌
    ctx.fillStyle = mix('#222', '#1a1712', fog); ctx.fillRect(l, bt - hh * 0.14, w, hh * 0.14);
    ctx.fillStyle = mix('#f2f2ea', '#1a1712', fog); ctx.fillRect(l + w * 0.38, bt - hh * 0.3, w * 0.24, hh * 0.1);
    // 尾燈（煞車時更亮並發光）
    const tlY = tp + hh * (car.type === 'car' || car.type === 'suv' ? 0.5 : 0.72);
    const tlW = w * 0.18, tlH = Math.max(1, hh * 0.09);
    const bright = car.braking ? 1 : 0.55;
    for (const tx of [l + w * 0.04, r - w * 0.04 - tlW]) {
      ctx.fillStyle = `rgba(255,${car.braking ? 40 : 30},30,${0.6 + 0.4 * bright})`;
      ctx.fillRect(tx, tlY, tlW, tlH);
      if (car.braking) {
        const gx = tx + tlW / 2, gy = tlY + tlH / 2, gr = Math.max(3, tlW * 1.6);
        const gl = ctx.createRadialGradient(gx, gy, 0, gx, gy, gr);
        gl.addColorStop(0, 'rgba(255,60,40,0.55)'); gl.addColorStop(1, 'rgba(255,40,30,0)');
        ctx.fillStyle = gl; ctx.fillRect(gx - gr, gy - gr, gr * 2, gr * 2);
      }
    }
  }

  drawLaneLabels() {
    const { ctx, W, H } = this;
    const n = this.speeds.length;
    const pad = 6, gap = 6;
    // 方框寬度依車道數縮放，保證全部放得進畫面
    const bw = Math.min(96, (W - pad * 2 - gap * (n - 1)) / n);
    const bh = Math.max(34, Math.min(44, bw * 0.48));
    const big = Math.max(14, Math.min(22, bw * 0.24));
    const small = Math.max(10, Math.min(13, bw * 0.14));
    // 先對齊各車道位置，再夾在畫面內並避免重疊
    const xs = [];
    for (let i = 0; i < n; i++) {
      const [sx] = this.P(this.laneX(i), 0, 7.5);
      xs.push(Math.min(W - pad - bw / 2, Math.max(pad + bw / 2, sx)));
    }
    for (let i = 1; i < n; i++) xs[i] = Math.max(xs[i], xs[i - 1] + bw + gap);
    for (let i = n - 1; i >= 0; i--) {
      xs[i] = Math.min(xs[i], W - pad - bw / 2);
      if (i < n - 1) xs[i] = Math.min(xs[i], xs[i + 1] - bw - gap);
    }
    const y = H - bh - 8;
    for (let i = 0; i < n; i++) {
      const lv = this.opts.levels(this.raw[i]);
      const cx = xs[i], x = cx - bw / 2;
      const rec = this.opts.recommendLane === i;
      const label = this.raw[i] == null ? '—' : `${Math.round(this.raw[i])}`;
      ctx.fillStyle = 'rgba(10,12,16,0.8)';
      roundRect(ctx, x, y, bw, bh, 9); ctx.fill();
      ctx.strokeStyle = lv?.color || '#999'; ctx.lineWidth = rec ? 3 : 2;
      roundRect(ctx, x, y, bw, bh, 9); ctx.stroke();
      ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
      ctx.font = `800 ${big}px system-ui, sans-serif`;
      const numW = ctx.measureText(label).width;
      ctx.font = `500 ${small - 1}px system-ui, sans-serif`;
      const unitW = ctx.measureText('km/h').width;
      const startX = cx - (numW + 3 + unitW) / 2;
      const lineY = y + bh * 0.5;
      ctx.textAlign = 'left';
      ctx.fillStyle = '#fff'; ctx.font = `800 ${big}px system-ui, sans-serif`; ctx.fillText(label, startX, lineY);
      ctx.fillStyle = '#cbd5e1'; ctx.font = `500 ${small - 1}px system-ui, sans-serif`; ctx.fillText('km/h', startX + numW + 3, lineY);
      ctx.textAlign = 'center';
      ctx.font = `700 ${small}px system-ui, sans-serif`; ctx.fillStyle = lv?.color || '#ccc';
      ctx.fillText(lv?.label || '無資料', cx, y + bh - 7);
      if (rec) {
        ctx.fillStyle = '#22c55e'; roundRect(ctx, cx - 20, y - 17, 40, 17, 8); ctx.fill();
        ctx.fillStyle = '#04210f'; ctx.font = '800 11px system-ui, sans-serif'; ctx.fillText('建議', cx, y - 4.5);
      }
    }
  }

  drawCameraOverlay(t) {
    const { ctx, W, H } = this;
    // 雜訊
    if (!this.noise) {
      const nc = document.createElement('canvas'); nc.width = 160; nc.height = 90;
      const nx = nc.getContext('2d'); const id = nx.createImageData(160, 90);
      for (let k = 0; k < id.data.length; k += 4) { const v = Math.random() * 255; id.data[k] = id.data[k + 1] = id.data[k + 2] = v; id.data[k + 3] = 22; }
      nx.putImageData(id, 0, 0); this.noise = nc;
    }
    ctx.save();
    ctx.globalAlpha = 0.6;
    const ox = (t * 0.37) % 40, oy = (t * 0.21) % 30;
    ctx.drawImage(this.noise, -ox, -oy, W + 60, H + 60);
    ctx.restore();
    // 暗角
    const v = ctx.createRadialGradient(W / 2, H / 2, H * 0.3, W / 2, H / 2, W * 0.7);
    v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,0.55)');
    ctx.fillStyle = v; ctx.fillRect(0, 0, W, H);
    // 掃描線
    ctx.fillStyle = 'rgba(0,0,0,0.08)';
    for (let y = 0; y < H; y += 3) ctx.fillRect(0, y, W, 1);
    // OSD
    const d = new Date();
    const ts = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
    ctx.font = '600 13px ui-monospace, Menlo, monospace'; ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(8, 8, ctx.measureText(ts).width + 12, 20);
    ctx.fillStyle = '#f8fafc'; ctx.fillText(ts, 14, 23);
    if (this.opts.camLabel) {
      const w = ctx.measureText(this.opts.camLabel).width + 12;
      ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(8, H - 28, w, 20);
      ctx.fillStyle = '#f8fafc'; ctx.fillText(this.opts.camLabel, 14, H - 13);
    }
    ctx.textAlign = 'right'; ctx.fillStyle = 'rgba(250,204,21,0.95)'; ctx.fillText('模擬畫面 SIM', W - 12, 23);
  }
}

function p2(n) { return String(n).padStart(2, '0'); }
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function hex(c) { const h = c.replace('#', ''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); }
function hexA(c, a) { return `rgba(${hex(c)},${a})`; }
function mix(a, b, t) { const A = hex(a), B = hex(b); return `#${A.map((v, i) => Math.round(v * (1 - t) + B[i] * t).toString(16).padStart(2, '0')).join('')}`; }
function shade(c, k) {
  if (c.startsWith('#')) return `#${hex(c).map((v) => Math.min(255, Math.round(v * k)).toString(16).padStart(2, '0')).join('')}`;
  return c;
}
