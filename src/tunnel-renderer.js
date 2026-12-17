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
    this.staticVer = 0;
    this.setScene(opts.scene);
    this.setLanes(opts.lanes);
    this.resize();
    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
  }

  rand() { this.seed = (this.seed * 16807) % 2147483647; return (this.seed - 1) / 2147483646; }

  // 場景：{ tunnelId } 或 { road, km, dir }，決定隧道內部或沿線景觀
  setScene(scene) {
    const key = JSON.stringify(scene || null);
    if (key === this.sceneKey) return;
    this.sceneKey = key;
    this.scene = scene || null;
    this.tunnelStyle = tunnelStyle(scene?.tunnelId);
    this.roadStyle = roadStyle(scene);
    this.staticVer = (this.staticVer || 0) + 1;
  }

  // 封閉車道（laneId 陣列，0 = 內側）：畫紅色 ✕；建議車道若被封閉就不畫綠箭頭
  setClosed(lanes) { this.closed = new Set(lanes || []); }

  setLanes(speeds, recommendLane = this.opts.recommendLane) {
    const sig = `${speeds.join(',')}|${recommendLane}`;
    if (sig !== this.laneSig) { this.laneSig = sig; this.staticVer = (this.staticVer || 0) + 1; }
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
    this.dpr = dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.staticVer++;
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

  // 每一格：貼上快取好的靜態場景，再畫會動的車和標籤（靜態場景只在改變時重畫一次 → 細節多也不吃效能）
  draw(t) {
    const { ctx } = this;
    this.ensureStatic();
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.c.width, this.c.height);
    ctx.drawImage(this.bg, 0, 0);
    ctx.restore();

    // 路面層：建議車道的流動呼吸箭頭、封閉車道紅色光帶（都在車子下面，車子從上面開過）
    if (!this.opts.camera) this.drawLaneBands(t);

    // 車輛（由遠而近）
    const all = [];
    this.cars.forEach((list, i) => list.forEach((c) => all.push([i, c])));
    all.sort((a, b) => b[1].z - a[1].z);
    const shClosed = this.opts.shoulder && this.opts.shoulderClosed ? this.speeds.length - 1 : -1;
    for (const [i, car] of all) {
      if (car.z < Z_NEAR + 1 || car.z > Z_FAR || i === shClosed) continue;
      this.drawCar(this.laneX(i) + car.jitter, car);
    }

    // 封閉車道紅色 ✕（浮在車子上方、閃爍）
    if (!this.opts.camera) this.drawLaneSignals(t);

    // 下雨：雨絲＋路面反光
    if (this.opts.openRoad && this.scene?.weather === 'rain') this.drawRain(t);

    // 近處車道速度標籤
    if (!this.opts.camera) this.drawLaneLabels();
    else this.drawCameraOverlay(t);
  }

  // 雨絲：斜斜往下的細線（位置隨時間移動），路面加一層淡淡的濕亮反光
  drawRain(t) {
    const { ctx, W, H } = this;
    if (!this.rainDrops) {
      this.rainDrops = Array.from({ length: 90 }, (_, i) => ({ x: (i * 97.13) % 1, y: (i * 53.71) % 1, l: 0.04 + ((i * 7) % 10) / 160, v: 0.9 + ((i * 13) % 10) / 20 }));
    }
    const g = ctx.createLinearGradient(0, this.hy, 0, H);
    g.addColorStop(0, 'rgba(180,200,220,0.10)'); g.addColorStop(1, 'rgba(180,200,220,0.02)');
    ctx.fillStyle = g; ctx.fillRect(0, this.hy, W, H - this.hy);
    ctx.strokeStyle = this.night ? 'rgba(190,205,225,0.35)' : 'rgba(225,235,245,0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    const tt = t / 1000;
    for (const d of this.rainDrops) {
      const y = ((d.y + tt * d.v) % 1) * H, x = ((d.x + tt * 0.08) % 1) * W, len = d.l * H;
      ctx.moveTo(x, y); ctx.lineTo(x - len * 0.18, y + len);
    }
    ctx.stroke();
  }

  ensureStatic() {
    const night = isNight();
    const key = `${this.c.width}x${this.c.height}|${night}|${this.staticVer}`;
    if (key === this.bgKey && this.bg) return;
    this.bgKey = key;
    this.night = night;
    if (!this.bg) this.bg = document.createElement('canvas');
    this.bg.width = this.c.width; this.bg.height = this.c.height;
    const bctx = this.bg.getContext('2d');
    bctx.setTransform(this.dpr || 1, 0, 0, this.dpr || 1, 0, 0);
    const real = this.ctx;
    this.ctx = bctx;
    try { this.drawStatic(); } finally { this.ctx = real; }
  }

  drawStatic() {
    const { ctx, W, H } = this;
    const n = this.speeds.length;
    const halfRoad = (n * LANE_W) / 2 + SHOULDER;
    const T = this.tunnelStyle;
    ctx.clearRect(0, 0, W, H);

    const open = !!this.opts.openRoad;
    if (open) this.drawOpenScene(halfRoad, n);
    else {
      // 遠端出口光（顏色依隧道照明）
      const [ex, ey] = this.P(0, 2.5, Z_FAR);
      const g0 = ctx.createRadialGradient(ex, ey, 1, ex, ey, W * 0.25);
      g0.addColorStop(0, T.exit[0]); g0.addColorStop(0.08, T.exit[1]); g0.addColorStop(1, T.exit[2]);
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
          if (midY < 0.9) base = T.curb; // 側溝/路緣
          else if (midY < T.tileTop) base = ringIdx % 2 ? T.tile : T.tile.map((v) => v - 9); // 磁磚／壁板
          else if (midY < WALL_H + 0.3) base = T.upper;
          else base = T.arch; // 拱頂
          const shade = 0.55 + 0.45 * Math.abs(Math.cos((k / (prof.length - 1)) * Math.PI));
          const fogC = T.fog;
          const col = base.map((c, j) => Math.round(c * shade * (1 - fog) + fogC[j] * fog));
          this.quad([xa, ya, z0], [xb, yb, z0], [xb, yb, z1], [xa, ya, z1], `rgb(${col})`);
        }
        // 環縫
        ctx.strokeStyle = `rgba(0,0,0,${0.25 * (1 - fog)})`; ctx.lineWidth = 1;
        ctx.beginPath();
        prof.forEach(([x, y], k) => { const [sx, sy] = this.P(x, y, z1); k ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
        ctx.stroke();
        // 壁面色帶（例如雪山隧道的藍色線條）
        if (T.stripe) {
          const a = 1 - fog;
          for (const sx of [-1, 1]) {
            const x = sx * (halfRoad + 0.8);
            this.quad([x, T.tileTop - 0.2, z0], [x, T.tileTop - 0.06, z0], [x, T.tileTop - 0.06, z1], [x, T.tileTop - 0.2, z1], hexA(T.stripe, 0.7 * a));
          }
        }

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

    // 開放中的路肩（最外側）：路面顏色較淺、地上漆「路肩」字樣，跟一般車道之間是白色實線
    const shIdx = this.opts.shoulder ? n - 1 : -1;
    if (shIdx >= 0) {
      const lx = this.laneX(shIdx), hw = LANE_W / 2;
      if (this.opts.shoulderClosed) {
        // 不在開放時段：整條淡紅色鋪滿（禁止行駛，不寫字）
        this.quad([lx - hw + 0.12, 0.009, Z_NEAR], [lx + hw, 0.009, Z_NEAR], [lx + hw, 0.009, Z_FAR], [lx - hw + 0.12, 0.009, Z_FAR], 'rgba(239,68,68,0.30)');
      } else {
        this.quad([lx - hw, 0.008, Z_NEAR], [lx + hw, 0.008, Z_NEAR], [lx + hw, 0.008, Z_FAR], [lx - hw, 0.008, Z_FAR], 'rgba(150,140,120,0.16)');
        for (const z of [11, 34]) this.roadText('路肩', lx, z, 'rgba(250,250,245,0.85)');
      }
    }

    // 出口／加速車道（外側多出來的）：綠色淡底、地面斜箭頭＋「出口」字、遠處分岔的槽化線、上方綠色出口標誌
    const aux = this.opts.aux;
    const K = this.opts.kinds || null; // 實地車道配置（M 主線、X 出口、E 匯入、A 縮減、B 往國3、S 路肩）
    const isAux = (i) => (K ? K[i] !== 'M' && K[i] !== 'S' : aux && i >= aux.from && i < aux.from + aux.n && i !== shIdx);
    if (K) {
      // 每條特殊車道的路面標示
      for (let i = 0; i < n; i++) {
        const k = K[i], lx = this.laneX(i), hw = LANE_W / 2;
        const dst = this.opts.dest?.[i];
        if (k === 'M' && dst) {
          // 往哪裡的車道（平面／高架／快速）：淡色底＋直行箭頭＋地面字
          const dt = { 平面: 'rgba(251,191,36,0.10)', 高架: 'rgba(59,130,246,0.13)', 快速: 'rgba(34,197,94,0.11)' }[dst] || 'rgba(148,163,184,0.10)';
          this.quad([lx - hw + 0.2, 0.009, Z_NEAR], [lx + hw - 0.2, 0.009, Z_NEAR], [lx + hw - 0.2, 0.009, 130], [lx - hw + 0.2, 0.009, 130], dt);
          for (const z of [7, 22]) this.arrow(lx, z, 'rgba(245,245,240,0.85)');
          this.roadText(dst, lx, 14, 'rgba(250,250,245,0.85)');
          continue;
        }
        if (k === 'M' || k === 'S') continue;
        const tint = { X: 'rgba(34,197,94,0.10)', E: 'rgba(56,189,248,0.10)', A: 'rgba(251,191,36,0.10)', B: 'rgba(59,130,246,0.14)' }[k];
        this.quad([lx - hw + 0.2, 0.009, Z_NEAR], [lx + hw - 0.2, 0.009, Z_NEAR], [lx + hw - 0.2, 0.009, 130], [lx - hw + 0.2, 0.009, 130], tint);
        if (k === 'X') { for (const z of [7, 19]) this.slantArrow(lx, z, 1); this.roadText('出口', lx, 13.5, 'rgba(250,250,245,0.8)'); }
        else if (k === 'E' || k === 'A') { for (const z of [7, 19]) this.slantArrow(lx, z, -1); } // 匯入／縮減：往左併入
        else if (k === 'B') { for (const z of [7, 22]) this.arrow(lx, z, 'rgba(245,245,240,0.85)'); this.roadText('國3', lx, 14, 'rgba(250,250,245,0.85)'); }
      }
    } else if (aux) {
      const xa = this.laneX(aux.from) - LANE_W / 2, xb = this.laneX(aux.from + aux.n - 1) + LANE_W / 2;
      this.quad([xa, 0.009, Z_NEAR], [xb, 0.009, Z_NEAR], [xb, 0.009, 130], [xa, 0.009, 130], 'rgba(34,197,94,0.10)');
      for (let i = aux.from; i < aux.from + aux.n; i++) {
        const lx = this.laneX(i);
        for (const z of [7, 19]) this.slantArrow(lx, z, aux.kind === 'merge' ? -1 : 1);
        if (aux.kind === 'exit') this.roadText('出口', lx, 13.5, 'rgba(250,250,245,0.8)');
      }
    }

    // 車道建議 / 等級染色
    for (let i = 0; i < n; i++) {
      if (i === shIdx || isAux(i)) continue;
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
      } else if (i === shIdx) {
        // 路肩左側線：跟真的一樣是連續白色實線（路面邊線約 15 公分，比車道虛線寬、不中斷）
        this.line(x + 0.02, lineCol, 0.17, false);
      } else if (this.opts.lines?.[i - 1]) {
        // 實地配置的分隔線：d 一般虛線、D 粗虛線（出口／匯入）、s 白色實線
        const st = this.opts.lines[i - 1];
        if (st === 's') this.line(x, lineCol, 0.15, false);
        else if (st === 'D') this.line(x, lineCol, 0.45, true);
        else this.line(x, lineCol, 0.12, true);
      } else if (aux && i === aux.from) {
        this.line(x, lineCol, 0.45, true); // 出口車道分隔線：粗虛線
      } else if (this.opts.noLaneChange) {
        this.line(x - 0.12, lineCol, 0.12, false);
        this.line(x + 0.12, lineCol, 0.12, false);
      } else {
        this.line(x, lineCol, 0.12, true);
      }
    }


    if (open) { this.drawRoadside(halfRoad); if (this.roadStyle.overhead) this.drawViaduct(halfRoad); }
    else {
      this.drawTunnelFixtures(halfRoad);

    }
    if (this.opts.guide && open) this.guideSign(this.opts.guide);
    else if (aux) this.auxSign(aux);

  }

  // ── 隧道內部設施（依各隧道風格）──
  drawTunnelFixtures(halfRoad) {
    const { ctx } = this;
    const T = this.tunnelStyle;
    const [lr, lg, lb] = T.light;
    if (T.lightType === 'strip') {
      // 連續燈帶（兩側上緣一整條）
      for (const side of [-1, 1]) {
        const x = side * (halfRoad + 0.55), y = WALL_H + 0.75;
        this.quad([x, y - 0.18, Z_NEAR], [x, y + 0.18, Z_NEAR], [x, y + 0.18, Z_FAR], [x, y - 0.18, Z_FAR], `rgba(${lr},${lg},${lb},0.22)`);
        this.quad([x, y - 0.06, Z_NEAR], [x, y + 0.06, Z_NEAR], [x, y + 0.06, Z_FAR], [x, y - 0.06, Z_FAR], `rgb(${lr},${lg},${lb})`);
      }
    }
    // 燈具（strip 也有稍亮的燈點）
    const step = T.lightType === 'sodium' ? 10 : T.lightType === 'strip' ? 24 : 12;
    for (let z = Z_FAR - (Z_FAR % step); z > Z_NEAR + 2; z -= step) {
      const fog = Math.min(1, z / Z_FAR);
      for (const side of [-1, 1]) {
        const x = side * (halfRoad + 0.5), y = WALL_H + 0.9;
        const [sx, sy] = this.P(x, y, z);
        const s = Math.max(1, (1.6 * this.f) / z);
        const gl = ctx.createRadialGradient(sx, sy, 0, sx, sy, s * 2.4);
        gl.addColorStop(0, `rgba(${lr},${lg},${lb},${0.95 - fog * 0.4})`);
        gl.addColorStop(0.3, `rgba(${lr},${Math.round(lg * 0.9)},${Math.round(lb * 0.75)},${0.35 - fog * 0.2})`);
        gl.addColorStop(1, `rgba(${lr},${lg},${lb},0)`);
        ctx.fillStyle = gl; ctx.fillRect(sx - s * 2.4, sy - s * 2.4, s * 4.8, s * 4.8);
        ctx.fillStyle = `rgb(${Math.min(255, lr + 20)},${Math.min(255, lg + 20)},${Math.min(255, lb + 30)})`;
        ctx.fillRect(sx - s * 0.5, sy - s * 0.12, s, s * 0.24);
      }
    }
    // 噴流風機（成對吊在拱頂）
    if (T.fans) {
      for (let z = 160; z > 15; z -= 70) {
        for (const fx of [-1.6, 1.6]) {
          const y = WALL_H + 0.9;
          const fog = Math.min(0.7, z / Z_FAR);
          // 吊架 + 風機本體（銀灰色圓筒）
          this.quad([fx - 0.05, y + 0.45, z + 1.5], [fx + 0.05, y + 0.45, z + 1.5], [fx + 0.05, WALL_H + ARCH_H, z + 1.5], [fx - 0.05, WALL_H + ARCH_H, z + 1.5], mix('#6b7078', '#1a1712', fog));
          this.quad([fx - 0.6, y + 0.5, z + 4], [fx + 0.6, y + 0.5, z + 4], [fx + 0.6, y + 0.5, z], [fx - 0.6, y + 0.5, z], mix('#9aa0a8', '#1a1712', fog));
          const [cx, cy] = this.P(fx, y, z);
          const r = Math.max(1.5, (0.6 * this.f) / z);
          ctx.fillStyle = mix('#a3a9b1', '#1a1712', fog); ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = mix('#2a2d31', '#1a1712', fog); ctx.beginPath(); ctx.arc(cx, cy, r * 0.74, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = mix('#7d838b', '#1a1712', fog); ctx.lineWidth = Math.max(0.5, r * 0.08);
          ctx.beginPath(); ctx.moveTo(cx - r * 0.7, cy); ctx.lineTo(cx + r * 0.7, cy); ctx.moveTo(cx, cy - r * 0.7); ctx.lineTo(cx, cy + r * 0.7); ctx.stroke();
        }
      }
    }
    // 緊急出口 / 避難指示（左側綠燈箱）、消防栓箱（右側紅箱）
    for (let z = 40; z < Z_FAR; z += T.exitEvery) {
      const x = -(halfRoad + 0.75);
      this.quad([x, 1.6, z], [x, 2.2, z], [x, 2.2, z + 1.2], [x, 1.6, z + 1.2], 'rgba(34,197,94,0.9)');
    }
    for (let z = 25; z < Z_FAR; z += 50) {
      const x = halfRoad + 0.78;
      this.quad([x, 0.9, z], [x, 1.7, z], [x, 1.7, z + 0.9], [x, 0.9, z + 0.9], 'rgba(200,30,30,0.85)');
    }
    // 雪山隧道：距離標示牌（白底）
    if (T.kmPlates) {
      for (let z = 60; z < Z_FAR; z += 100) {
        const x = halfRoad + 0.78;
        this.quad([x, 2.4, z], [x, 2.9, z], [x, 2.9, z + 1.4], [x, 2.4, z + 1.4], 'rgba(235,240,245,0.9)');
      }
    }
  }

  // ── 開放道路：依路線（國1／國3／國5／快速公路／西濱…）換景觀 ──
  drawOpenScene(halfRoad, n) {
    const { ctx, W, H } = this;
    const S = this.roadStyle, night = this.night;
    const rnd = prng(S.seed);
    // 天空
    // 天氣（sun 晴、cloud 陰、rain 雨；沒有天氣資料照舊）
    const wx = this.scene?.weather || null;
    const sky = ctx.createLinearGradient(0, 0, 0, this.hy);
    if (night) { sky.addColorStop(0, wx === 'rain' || wx === 'cloud' ? '#0b0d12' : '#05070f'); sky.addColorStop(1, S.far === 'city' ? '#2a2a3a' : '#1b2338'); }
    else if (wx === 'rain') { sky.addColorStop(0, '#56616c'); sky.addColorStop(1, '#9aa4ad'); }
    else if (wx === 'cloud') { sky.addColorStop(0, '#7f8b97'); sky.addColorStop(1, '#c4ccd3'); }
    else { sky.addColorStop(0, '#5b9bd5'); sky.addColorStop(1, S.far === 'coast' ? '#e3eef5' : '#cfe3f1'); }
    ctx.fillStyle = sky; ctx.fillRect(0, 0, W, this.hy + 1);
    if (!night && wx === 'sun') {
      // 太陽：外圈光暈
      const sx = W * 0.16, sy = this.hy * 0.3, r = Math.max(10, H * 0.045);   // 左上（右上被時速圈擋住）
      const g = ctx.createRadialGradient(sx, sy, r * 0.4, sx, sy, r * 4);
      g.addColorStop(0, 'rgba(255,244,200,0.95)'); g.addColorStop(0.25, 'rgba(255,236,170,0.45)'); g.addColorStop(1, 'rgba(255,236,170,0)');
      ctx.fillStyle = g; ctx.fillRect(sx - r * 4, sy - r * 4, r * 8, r * 8);
      ctx.fillStyle = '#fff6d6'; ctx.beginPath(); ctx.arc(sx, sy, r, 0, Math.PI * 2); ctx.fill();
    }
    if (!night && (wx === 'cloud' || wx === 'rain')) {
      // 陰天／雨天：一層層灰色雲
      for (let k = 0; k < 9; k++) {
        const cx = rnd() * W, cy = this.hy * (0.05 + rnd() * 0.55), w = W * (0.12 + rnd() * 0.16);
        ctx.fillStyle = wx === 'rain' ? `rgba(70,78,88,${0.35 + rnd() * 0.3})` : `rgba(150,158,168,${0.35 + rnd() * 0.3})`;
        for (let j = 0; j < 5; j++) { ctx.beginPath(); ctx.ellipse(cx + (j - 2) * w * 0.3, cy + (j % 2) * w * 0.05, w * 0.3, w * 0.12, 0, 0, Math.PI * 2); ctx.fill(); }
      }
    } else if (!night && S.far !== 'city') {
      // 幾朵雲
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      for (let k = 0; k < 4; k++) {
        const cx = rnd() * W, cy = this.hy * (0.15 + rnd() * 0.45), w = W * (0.08 + rnd() * 0.1);
        for (let j = 0; j < 4; j++) { ctx.beginPath(); ctx.ellipse(cx + (j - 1.5) * w * 0.35, cy + (j % 2) * w * 0.06, w * 0.32, w * 0.14, 0, 0, Math.PI * 2); ctx.fill(); }
      }
    }
    // 遠景
    if (S.far === 'mountain' || S.far === 'yilan') {
      const layers = night ? ['#0d1320', '#111a24', '#131f1a'] : ['#8ea3b6', '#6f8e83', '#557a5c'];
      const hs = S.far === 'yilan' ? [0.2, 0.13, 0.06] : [0.22, 0.15, 0.09];
      layers.forEach((c, k) => this.ridge(c, hs[k] * H, 3 + k * 2, rnd, S.far === 'yilan' ? 'right' : null));
    } else if (S.far === 'hills') {
      this.ridge(night ? '#0f1622' : '#94a9b4', H * 0.1, 3, rnd);
      this.ridge(night ? '#121c16' : '#6f9070', H * 0.06, 6, rnd);
    } else if (S.far === 'plain') {
      this.ridge(night ? '#101722' : '#a3b5bf', H * 0.045, 2, rnd);
      this.treeLine(night ? '#0f1710' : '#5d7d4c', rnd);
    } else if (S.far === 'city') {
      this.ridge(night ? '#0e1420' : '#9fb0bc', H * 0.06, 2, rnd);
      this.skyline(rnd);
    } else if (S.far === 'coast') {
      this.ridge(night ? '#101722' : '#a7b8c2', H * 0.035, 2, rnd, S.seaSide === 1 ? 'left' : 'right');
    }
    // 地面
    const groundTop = { grass: ['#9fb38a', '#4f6b3a'], forest: ['#6f8f62', '#34502c'], paddy: ['#a9c46c', '#557a2e'], city: ['#8f978f', '#5a625a'], coast: ['#b8b48f', '#6e7a4f'] }[S.ground] || ['#9fb38a', '#4f6b3a'];
    const gr = ctx.createLinearGradient(0, this.hy, 0, H);
    if (S.elevated) { gr.addColorStop(0, night ? '#14171d' : '#8e959c'); gr.addColorStop(1, night ? '#0a0c10' : '#5b6168'); } // 高架下方的城市地面（比路面低、偏灰）
    else { gr.addColorStop(0, night ? '#151b14' : groundTop[0]); gr.addColorStop(1, night ? '#0c100b' : groundTop[1]); }
    ctx.fillStyle = gr; ctx.fillRect(0, this.hy, W, H - this.hy);
    if (S.ground === 'paddy' && !night) {
      // 稻田田埂
      ctx.strokeStyle = 'rgba(80,110,40,0.35)'; ctx.lineWidth = 1;
      for (let z = 12; z < Z_FAR; z *= 1.35) { for (const sd of [-1, 1]) { const [a, b] = this.P(sd * (halfRoad + 4), 0, z), [c2, d] = this.P(sd * 300, 0, z); ctx.beginPath(); ctx.moveTo(a, b); ctx.lineTo(c2, d); ctx.stroke(); } }
    }
    if (S.far === 'coast') this.sea(halfRoad, S.seaSide);
    // 路面（由遠而近，遠處偏霧色）
    const slab = 10;
    const wide = S.median === 'shrub' ? 4.5 : 1.2;
    for (let z = Z_FAR; z > Z_NEAR; z -= slab) {
      const z0 = Math.max(Z_NEAR, z - slab), z1 = z;
      const fog = Math.min(1, (z0 - Z_NEAR) / Z_FAR);
      const base = night ? 34 : 78, haze = night ? 30 : 150;
      const c = Math.round(base * (1 - fog) + haze * fog);
      this.quad([-halfRoad - 1.2, 0, z0], [halfRoad + 1.4, 0, z0], [halfRoad + 1.4, 0, z1], [-halfRoad - 1.2, 0, z1], `rgb(${c},${c},${c + 2})`);
      if (S.median === 'shrub') {
        // 寬中央分隔帶（草地）
        const g = night ? [24, 34, 22] : [104, 140, 80];
        const gc = g.map((v) => Math.round(v * (1 - fog) + haze * fog * 0.6));
        this.quad([-halfRoad - wide - 1.2, 0.02, z0], [-halfRoad - 1.4, 0.02, z0], [-halfRoad - 1.4, 0.02, z1], [-halfRoad - wide - 1.2, 0.02, z1], `rgb(${gc})`);
      }
      for (let i = 0; i < n; i++) {
        const lx = this.laneX(i);
        for (const off of [-0.9, 0.9]) this.quad([lx + off - 0.35, 0, z0], [lx + off + 0.35, 0, z0], [lx + off + 0.35, 0, z1], [lx + off - 0.35, 0, z1], `rgba(0,0,0,${0.12 * (1 - fog)})`);
      }
    }
    if (S.far === 'coast' && S.windmills) this.windmills(halfRoad, S.seaSide, rnd);
  }

  // 遠山稜線（螢幕座標）；side = 'left' / 'right' 只畫一側
  ridge(color, height, waves, rnd, side = null) {
    const { ctx, W } = this;
    const ph = rnd() * 10, ph2 = rnd() * 10;
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.moveTo(0, this.hy + 1);
    for (let x = 0; x <= W; x += W / 48) {
      let k = 1;
      if (side === 'right') k = Math.max(0.08, Math.min(1, (x / W - 0.35) * 2.2));
      if (side === 'left') k = Math.max(0.08, Math.min(1, (0.65 - x / W) * 2.2));
      const y = (Math.sin((x / W) * waves + ph) * 0.45 + Math.sin((x / W) * waves * 2.7 + ph2) * 0.2 + 0.75) * height * k;
      ctx.lineTo(x, this.hy - y);
    }
    ctx.lineTo(W, this.hy + 1); ctx.closePath(); ctx.fill();
  }

  treeLine(color, rnd) {
    const { ctx, W } = this;
    ctx.fillStyle = color;
    for (let x = 0; x < W; x += 3 + rnd() * 6) {
      const r = 2 + rnd() * 4;
      ctx.beginPath(); ctx.ellipse(x, this.hy - r * 0.6, r, r * 0.9, 0, 0, Math.PI * 2); ctx.fill();
    }
  }

  // 城市天際線（夜間有亮燈的窗戶）
  skyline(rnd) {
    const { ctx, W, H } = this;
    const night = this.night;
    let x = -10;
    while (x < W) {
      const w = 8 + rnd() * 26, h = H * (0.03 + rnd() * rnd() * 0.16);
      const t = 60 + Math.round(rnd() * 40);
      ctx.fillStyle = night ? `rgb(${18 + t * 0.1},${20 + t * 0.1},${30 + t * 0.12})` : `rgb(${120 + t},${128 + t},${138 + t})`;
      ctx.fillRect(x, this.hy - h, w, h + 1);
      if (night) {
        for (let wy = this.hy - h + 3; wy < this.hy - 2; wy += 4) for (let wx = x + 2; wx < x + w - 2; wx += 4) {
          if (rnd() < 0.32) { ctx.fillStyle = rnd() < 0.8 ? 'rgba(255,214,140,0.85)' : 'rgba(200,225,255,0.8)'; ctx.fillRect(wx, wy, 1.6, 1.6); }
        }
      }
      x += w + rnd() * 3;
    }
  }

  // 海（side：1 = 右側、-1 = 左側）
  sea(halfRoad, side) {
    const { ctx, W, H } = this;
    const night = this.night;
    const [ax, ay] = this.P(side * (halfRoad + 25), 0, Z_FAR), [bx] = this.P(side * (halfRoad + 25), 0, 6);
    const edgeX = side > 0 ? Math.min(ax, bx) : Math.max(ax, bx);
    const g = ctx.createLinearGradient(0, this.hy, 0, H);
    g.addColorStop(0, night ? '#0b1626' : '#8fb8d0'); g.addColorStop(1, night ? '#061020' : '#2f6f9a');
    ctx.fillStyle = g;
    ctx.beginPath();
    const [nx, ny] = this.P(side * (halfRoad + 25), 0, 6);
    ctx.moveTo(ax, ay);
    ctx.lineTo(side > 0 ? W : 0, this.hy); ctx.lineTo(side > 0 ? W : 0, H); ctx.lineTo(nx, Math.min(H, ny)); ctx.closePath(); ctx.fill();
    // 沙灘線
    ctx.strokeStyle = night ? 'rgba(120,120,100,0.4)' : 'rgba(230,220,180,0.9)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(nx, ny); ctx.stroke();
    void edgeX;
  }

  // 風力發電機（西濱沿線）
  windmills(halfRoad, side, rnd) {
    const { ctx } = this;
    const night = this.night;
    for (let z = 210; z > 30; z -= 45 + rnd() * 20) {
      const x = side * (halfRoad + 14 + rnd() * 8);
      const [bx, by] = this.P(x, 0, z), [tx, ty] = this.P(x, 60, z);
      const r = (ty - by) * -0.42;
      ctx.strokeStyle = night ? 'rgba(160,170,180,0.5)' : 'rgba(250,250,250,0.95)';
      ctx.lineWidth = Math.max(0.8, (1.2 * this.f) / z);
      ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(tx, ty); ctx.stroke();
      const a0 = rnd() * Math.PI * 2;
      ctx.lineWidth = Math.max(0.6, (0.8 * this.f) / z);
      for (let k = 0; k < 3; k++) { const a = a0 + (k * Math.PI * 2) / 3; ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(tx + Math.cos(a) * r, ty + Math.sin(a) * r); ctx.stroke(); }
      if (night) { ctx.fillStyle = 'rgba(255,40,40,0.9)'; ctx.fillRect(tx - 1, ty - 2, 2, 2); }
    }
  }

  // 路側設施：中央分隔（護欄／防眩板／綠帶）、右側（護欄／隔音牆／高架護牆／邊坡）、路燈、門架標誌
  drawRoadside(halfRoad) {
    const S = this.roadStyle, night = this.night;
    const mx = -halfRoad - 1.2;
    const k0 = (fog) => (v) => Math.round(v * (1 - fog * 0.6) + (night ? 20 : 170) * fog * 0.6);
    // 右側邊坡（先畫在後面）
    if (S.right === 'slope') {
      const sx = halfRoad + 2.2;
      for (let z = Z_FAR; z > Z_NEAR; z -= 10) {
        const z0 = Math.max(Z_NEAR, z - 10), fog = Math.min(1, z0 / Z_FAR), k = k0(fog);
        const c = night ? [22, 32, 22] : [92, 130, 70];
        this.quad([sx, 0, z0], [sx + 14, 9, z0], [sx + 14, 9, z], [sx, 0, z], `rgb(${k(c[0])},${k(c[1])},${k(c[2])})`);
        // 框格植生
        if (z % 20 === 0) this.quad([sx + 0.2, 0.15, z - 0.2], [sx + 14, 9.1, z - 0.2], [sx + 14, 9.1, z], [sx + 0.2, 0.15, z], `rgba(220,220,200,${night ? 0.08 : 0.35 * (1 - fog)})`);
      }
    }
    for (let z = Z_FAR; z > Z_NEAR; z -= 8) {
      const z0 = Math.max(Z_NEAR, z - 8);
      const fog = Math.min(1, z0 / Z_FAR), k = k0(fog);
      if (S.median === 'parapet') {
        // 高架：左側也是混凝土護牆（比紐澤西護欄高、垂直）
        this.quad([mx, 0, z0], [mx, 1.1, z0], [mx, 1.1, z], [mx, 0, z], `rgb(${k(night ? 64 : 176)},${k(night ? 64 : 174)},${k(night ? 62 : 168)})`);
        this.quad([mx, 1.1, z0], [mx - 0.3, 1.1, z0], [mx - 0.3, 1.1, z], [mx, 1.1, z], `rgb(${k(night ? 84 : 200)},${k(night ? 84 : 198)},${k(night ? 82 : 192)})`);
      } else {
        // 中央紐澤西護欄
        this.quad([mx, 0, z0], [mx + 0.25, 0.9, z0], [mx + 0.25, 0.9, z], [mx, 0, z], `rgb(${k(night ? 70 : 185)},${k(night ? 70 : 183)},${k(night ? 68 : 176)})`);
        this.quad([mx + 0.25, 0.9, z0], [mx - 0.2, 0.9, z0], [mx - 0.2, 0.9, z], [mx + 0.25, 0.9, z], `rgb(${k(night ? 90 : 210)},${k(night ? 90 : 208)},${k(night ? 88 : 200)})`);
      }
      const gx = halfRoad + 1.3;
      if (S.right === 'parapet' || S.right === 'soundwall') {
        // 高架護牆（混凝土）
        this.quad([gx, 0, z0], [gx, 1.1, z0], [gx, 1.1, z], [gx, 0, z], `rgb(${k(night ? 64 : 176)},${k(night ? 64 : 174)},${k(night ? 62 : 168)})`);
        if (S.right === 'soundwall' || S.soundwall) {
          // 隔音牆（半透明壓克力板 + H 型鋼柱）
          this.quad([gx, 1.1, z0], [gx, 3.8, z0], [gx, 3.8, z], [gx, 1.1, z], night ? `rgba(60,80,100,${0.35 * (1 - fog)})` : `rgba(150,185,200,${0.5 * (1 - fog) + 0.2})`);
        }
      } else {
        // 鋼板護欄
        this.quad([gx, 0.55, z0], [gx, 0.85, z0], [gx, 0.85, z], [gx, 0.55, z], `rgb(${k(night ? 80 : 170)},${k(night ? 82 : 175)},${k(night ? 86 : 180)})`);
      }
    }
    const { ctx } = this;
    // 中央防眩板（綠色）
    if (S.median === 'glare') {
      for (let z = 6; z < 140; z += 1.2) {
        const fog = Math.min(1, z / Z_FAR);
        this.quad([mx - 0.1, 0.9, z], [mx + 0.2, 0.9, z + 0.25], [mx + 0.2, 1.75, z + 0.25], [mx - 0.1, 1.75, z], night ? `rgba(20,60,40,${0.8 - fog * 0.5})` : `rgba(46,125,80,${0.95 - fog * 0.5})`);
      }
    }
    // 中央綠帶灌木
    if (S.median === 'shrub') {
      const rnd = prng(S.seed + 7);
      for (let z = 150; z > 6; z -= 3 + rnd() * 4) {
        const x = mx - 1.2 - rnd() * 2.8;
        const [sx, sy] = this.P(x, 0.6, z);
        const r = Math.max(1, ((0.8 + rnd() * 0.6) * this.f) / z);
        ctx.fillStyle = night ? '#132216' : `rgb(${50 + rnd() * 20},${100 + rnd() * 30},${50 + rnd() * 15})`;
        ctx.beginPath(); ctx.ellipse(sx, sy, r * 1.2, r, 0, 0, Math.PI * 2); ctx.fill();
      }
    }
    // 柱：護欄立柱或隔音牆鋼柱
    const gx = halfRoad + 1.35;
    if (S.right === 'guard' || S.right === 'slope') {
      for (let z = Z_FAR - (Z_FAR % 4); z > Z_NEAR; z -= 4) this.quad([gx, 0, z], [gx, 0.8, z], [gx, 0.8, z + 0.25], [gx, 0, z + 0.25], night ? '#3a3d42' : '#6b7077');
    } else if (S.right === 'soundwall' || S.soundwall) {
      for (let z = Z_FAR - (Z_FAR % 4); z > Z_NEAR; z -= 4) this.quad([gx, 1.1, z], [gx, 3.9, z], [gx, 3.9, z + 0.3], [gx, 1.1, z + 0.3], night ? '#2f3338' : '#5b6168');
    }
    // 路燈：中央高燈或右側路燈
    for (let z = Z_FAR - (Z_FAR % 45); z > Z_NEAR + 2; z -= 45) {
      if (S.lights === 'none') break;
      const arms = S.lights === 'median' ? [[mx, 1], [mx, -1]] : [[halfRoad + 1.8, -1]];
      for (const [x, dir] of arms) {
        const [bx, by] = this.P(x, 0, z), [tx, ty] = this.P(x, 11, z), [ax, ay] = this.P(x + dir * 2.4, 11, z);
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
    // 門架指示標誌（綠底白字）
    if (S.gantry) {
      const z = 75;
      const l = mx + 0.3, r = halfRoad + 1.3, top = 7.6, bot = 5.6;
      ctx.strokeStyle = night ? '#4b5563' : '#9aa0a8'; ctx.lineWidth = Math.max(1, (0.3 * this.f) / z);
      for (const x of [l, r]) { const [a, b] = this.P(x, 0, z), [c2, d] = this.P(x, top + 0.3, z); ctx.beginPath(); ctx.moveTo(a, b); ctx.lineTo(c2, d); ctx.stroke(); }
      const [a, b] = this.P(l, top + 0.3, z), [c2, d] = this.P(r, top + 0.3, z);
      ctx.beginPath(); ctx.moveTo(a, b); ctx.lineTo(c2, d); ctx.stroke();
      const signs = [[l + 0.6, (l + r) / 2 - 0.3], [(l + r) / 2 + 0.3, r - 0.6]];
      for (const [x0, x1] of signs) {
        this.quad([x0, bot, z], [x1, bot, z], [x1, top, z], [x0, top, z], night ? '#0b4d2c' : '#0f7a40');
        const [p0, q0] = this.P(x0, top, z), [p1, q1] = this.P(x1, bot, z);
        ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 1; ctx.strokeRect(p0 + 1.5, q0 + 1.5, p1 - p0 - 3, q1 - q0 - 3);
        ctx.fillStyle = night ? 'rgba(230,240,235,0.75)' : 'rgba(255,255,255,0.95)';
        const w = p1 - p0, h = q1 - q0;
        ctx.fillRect(p0 + w * 0.15, q0 + h * 0.25, w * 0.7, Math.max(1, h * 0.14));
        ctx.fillRect(p0 + w * 0.3, q0 + h * 0.58, w * 0.4, Math.max(1, h * 0.1));
      }
    }
  }

  // 呼吸：0..1，週期約 1.6 秒
  breath(t, period = 1600, phase = 0) { return 0.5 + 0.5 * Math.sin(((t / period) + phase) * Math.PI * 2); }

  // 路面層（畫在車子下面）：建議車道的流動箭頭、封閉車道的紅色光帶
  drawLaneBands(t) {
    const n = this.speeds.length;
    const rec = this.opts.recommendLane;
    const closed = this.closed || new Set();
    for (let i = 0; i < n; i++) {
      if (!closed.has(i)) continue;
      const lx = this.laneX(i), hw = LANE_W / 2 - 0.15;
      const a = 0.18 + 0.22 * this.breath(t, 900);
      this.quad([lx - hw, 0.012, Z_NEAR], [lx + hw, 0.012, Z_NEAR], [lx + hw, 0.012, 110], [lx - hw, 0.012, 110], `rgba(239,68,68,${a.toFixed(3)})`);
    }
    if (rec == null || rec >= n || closed.has(rec)) return;
    // 綠色箭頭：寬 2.8m（比車道 3.6m 窄、比車 1.8～2.5m 寬），一直往前流動，整體呼吸閃爍
    const lx = this.laneX(rec);
    const SP = 14, LEN = 6, SPEED = 9;                 // 間距 14m、箭頭長 6m、每秒往前 9m
    const off = ((t / 1000) * SPEED) % SP;
    const glow = 0.5 + 0.5 * this.breath(t, 1500);     // 呼吸 0.5～1
    for (let z = 4 + off; z < 75; z += SP) {
      const fade = Math.max(0, Math.min(1, (75 - z) / 30)) * Math.min(1, (z - 3) / 3);
      if (fade <= 0.02) continue;
      const a = glow * fade;
      this.roadArrow(lx, z, LEN, 2.8, 1.05, `rgba(34,197,94,${(0.35 * a).toFixed(3)})`, 0.35);  // 外光暈
      this.roadArrow(lx, z, LEN, 2.8, 1.05, `rgba(74,222,128,${(0.9 * a).toFixed(3)})`, 0);      // 本體
      this.roadArrow(lx, z, LEN, 2.8, 1.05, `rgba(220,252,231,${(0.55 * a).toFixed(3)})`, -0.32); // 亮芯
    }
  }

  // 路面上的箭頭（世界座標）：z = 箭尾，len 長度，headW 箭頭寬，shaftW 箭身寬；grow 正值往外擴（光暈）、負值往內縮（亮芯）
  roadArrow(x, z, len, headW, shaftW, color, grow) {
    const { ctx } = this;
    const hl = len * 0.42;                               // 箭頭部分長度
    const sw = Math.max(0.1, shaftW / 2 + grow), hw = Math.max(0.2, headW / 2 + grow * 1.4);
    const z0 = z - Math.max(0, grow), z1 = z + len - hl, z2 = z + len + Math.max(0, grow) * 1.6;
    const pts = [[x - sw, z0], [x + sw, z0], [x + sw, z1], [x + hw, z1], [x, z2], [x - hw, z1], [x - sw, z1]];
    ctx.beginPath();
    pts.forEach(([px, pz], k) => { const [sx, sy] = this.P(px, 0.02, Math.max(Z_NEAR + 0.2, pz)); k ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
    ctx.closePath(); ctx.fillStyle = color; ctx.fill();
  }

  drawLaneSignals(t) {
    const { ctx } = this;
    const n = this.speeds.length;
    const rec = this.opts.recommendLane;
    const closed = this.closed || new Set();
    ctx.save();
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    // 封閉車道：紅色 ✕ 閃爍呼吸（近、中、遠三個）
    for (const i of closed) {
      if (i < 0 || i >= n) continue;
      const lx = this.laneX(i);
      const a = 0.45 + 0.55 * this.breath(t, 900);
      for (const z of [12, 26]) {
        const [cx, cy] = this.P(lx, 1.6, z);
        const [ex] = this.P(lx + LANE_W * 0.3, 1.6, z);
        const r = ex - cx, lw = Math.max(2, r * 0.26);
        const path = () => { ctx.beginPath(); ctx.moveTo(cx - r, cy - r); ctx.lineTo(cx + r, cy + r); ctx.moveTo(cx + r, cy - r); ctx.lineTo(cx - r, cy + r); };
        path(); ctx.strokeStyle = `rgba(0,0,0,${(0.4 * a).toFixed(3)})`; ctx.lineWidth = lw + 4; ctx.stroke();
        path(); ctx.strokeStyle = `rgba(239,68,68,${(0.4 * a).toFixed(3)})`; ctx.lineWidth = lw * 2.4; ctx.stroke();
        path(); ctx.strokeStyle = `rgba(254,202,202,${a.toFixed(3)})`; ctx.lineWidth = lw; ctx.stroke();
      }
    }
    ctx.restore();
  }

  // 上方的高架橋（平面國道在高架下方時）：左右各一座橋面＋T 型橋墩，像汐止～五股那段
  drawViaduct(halfRoad) {
    const { ctx } = this;
    const night = this.night;
    const mx = -halfRoad - 1.2;
    const decks = [[mx - 7.5, mx + 3.2], [halfRoad - 1.5, halfRoad + 9]]; // [左緣, 右緣]（公尺）
    const y0 = 9.2, y1 = 10.8;   // 橋面下緣、上緣高度
    const k = (fog, v) => Math.round(v * (1 - fog * 0.7) + (night ? 18 : 190) * fog * 0.7);
    // 由遠而近：橋面底部、側面、護欄
    for (let z = Z_FAR; z > Z_NEAR; z -= 6) {
      const z0 = Math.max(Z_NEAR, z - 6), fog = Math.min(1, z0 / Z_FAR);
      const under = night ? 34 : 128, side = night ? 58 : 168;
      for (const [a, b] of decks) {
        this.quad([a, y0, z0], [b, y0, z0], [b, y0, z], [a, y0, z], `rgb(${k(fog, under)},${k(fog, under)},${k(fog, under + 3)})`);
        // 面向路中央的側面（看得到橋的厚度）
        const inner = a < 0 ? b : a;
        this.quad([inner, y0, z0], [inner, y1, z0], [inner, y1, z], [inner, y0, z], `rgb(${k(fog, side)},${k(fog, side)},${k(fog, side - 4)})`);
        this.quad([inner, y1, z0], [inner, y1 + 0.9, z0], [inner, y1 + 0.9, z], [inner, y1, z], `rgb(${k(fog, side + 12)},${k(fog, side + 12)},${k(fog, side + 8)})`);
      }
    }
    // 橋墩（每 40 公尺）：中央分隔島一排、右側路肩外一排；T 型蓋梁
    for (let z = Z_FAR - (Z_FAR % 40); z > Z_NEAR + 4; z -= 40) {
      const fog = Math.min(1, z / Z_FAR);
      const col = `rgb(${k(fog, night ? 66 : 176)},${k(fog, night ? 66 : 174)},${k(fog, night ? 64 : 168)})`;
      const cap = `rgb(${k(fog, night ? 76 : 190)},${k(fog, night ? 76 : 188)},${k(fog, night ? 74 : 182)})`;
      for (const [cx, [a, b]] of [[mx - 1.4, decks[0]], [halfRoad + 4.2, decks[1]]]) {
        this.quad([cx - 0.9, 0, z], [cx + 0.9, 0, z], [cx + 0.9, y0 - 1.2, z], [cx - 0.9, y0 - 1.2, z], col);
        this.quad([a + 0.4, y0 - 1.2, z], [b - 0.4, y0 - 1.2, z], [b - 0.4, y0, z], [a + 0.4, y0, z], cap);
      }
    }
    // 夜間：橋下的燈光
    if (night) {
      for (let z = 50; z < 170; z += 30) {
        for (const x of [mx - 1.4, halfRoad + 4.2]) {
          const [sx, sy] = this.P(x, y0 - 0.2, z);
          const r = Math.min(14, Math.max(2, (0.9 * this.f) / z));
          const gl = ctx.createRadialGradient(sx, sy, 0, sx, sy, r);
          gl.addColorStop(0, 'rgba(255,225,170,0.85)'); gl.addColorStop(1, 'rgba(255,210,140,0)');
          ctx.fillStyle = gl; ctx.fillRect(sx - r, sy - r, r * 2, r * 2);
        }
      }
    }
  }

  // 出口匝道：出口車道在前方約 30 公尺處往右分岔出去（中間是草地槽化區，主線右側變成實線）
  drawRamp(xa, xb) {
    const night = this.night;
    const w = xb - xa, SPLIT = 30;
    const off = (q) => (q > SPLIT ? ((q - SPLIT) / 45) ** 1.5 * 10 : 0);
    const white = 'rgba(236,236,230,0.9)';
    for (let z = 170; z > SPLIT - 2; z -= 3) {
      const z0 = Math.max(SPLIT - 2, z - 3);
      const fog = Math.min(1, z0 / Z_FAR);
      const c = Math.round((night ? 36 : 82) * (1 - fog) + (night ? 30 : 150) * fog);
      const a0 = xa + off(z0), a1 = xa + off(z);
      this.quad([a0, 0.004, z0], [a0 + w + 1.2, 0.004, z0], [a1 + w + 1.2, 0.004, z], [a1, 0.004, z], `rgb(${c},${c},${c + 2})`);
      if (a1 - xa > 0.4) {
        const g = night ? [22, 32, 22] : [104, 138, 82];
        const gc = g.map((v) => Math.round(v * (1 - fog * 0.6) + (night ? 20 : 170) * fog * 0.6));
        this.quad([xa + 0.15, 0.007, z0], [Math.max(xa + 0.15, a0 - 0.15), 0.007, z0], [a1 - 0.15, 0.007, z], [xa + 0.15, 0.007, z], `rgb(${gc})`);
      }
      this.quad([xa - 0.08, 0.01, z0], [xa + 0.12, 0.01, z0], [xa + 0.12, 0.01, z], [xa - 0.08, 0.01, z], white);
      this.quad([a0 - 0.05, 0.01, z0], [a0 + 0.12, 0.01, z0], [a1 + 0.12, 0.01, z], [a1 - 0.05, 0.01, z], white);
      this.quad([a0 + w + 1.05, 0.01, z0], [a0 + w + 1.2, 0.01, z0], [a1 + w + 1.2, 0.01, z], [a1 + w + 1.05, 0.01, z], white);
      this.quad([a0 + w + 1.3, 0, z0], [a0 + w + 1.3, 0.9, z0], [a1 + w + 1.3, 0.9, z], [a1 + w + 1.3, 0, z], `rgb(${Math.round(c * 1.9)},${Math.round(c * 1.9)},${Math.round(c * 1.85)})`);
    }
  }

  // 地面上的斜箭頭（dir 1 = 往右前方：出口；-1 = 往左前方：匯入主線）：沿著斜的方向畫完整箭頭
  slantArrow(x, z, dir) {
    const ang = dir * 0.62;                       // 約 35 度（透視會把右側車道往中間收，要斜一點才看得出來）
    const ux = Math.sin(ang), uz = Math.cos(ang);
    const px = uz, pz = -ux;
    const L = 4.6, HL = 1.9, SW = 0.24, HW = 0.75;
    const at = (a, b) => [x + ux * a + px * b, z + uz * a + pz * b];
    const pts = [at(0, -SW), at(0, SW), at(L - HL, SW), at(L - HL, HW), at(L, 0), at(L - HL, -HW), at(L - HL, -SW)];
    const { ctx } = this;
    ctx.beginPath();
    pts.forEach(([px2, pz2], k) => { const [sx, sy] = this.P(px2, 0.02, Math.max(Z_NEAR + 0.2, pz2)); k ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
    ctx.closePath(); ctx.fillStyle = 'rgba(245,245,240,0.85)'; ctx.fill();
  }

  // 門架指示看板（例如五股前：平面林口／平面新莊五股／高架桃園機場）：每塊蓋在它指的車道上方
  guideSign(guide) {
    const { ctx } = this;
    const z = 30, bot = 5.2, top = 8.4, head = 0.7;
    const n = this.speeds.length;
    const xl = this.laneX(0) - LANE_W / 2 - 0.4, xr = this.laneX(n - 1) + LANE_W / 2 + 0.4;
    const pole = 'rgba(200,205,210,0.9)';
    for (const x of [xl, xr]) this.quad([x - 0.15, 0, z], [x + 0.15, 0, z], [x + 0.15, top + 0.4, z], [x - 0.15, top + 0.4, z], pole);
    this.quad([xl, top + 0.2, z], [xr, top + 0.2, z], [xr, top + 0.4, z], [xl, top + 0.4, z], pole);
    for (const g of guide) {
      const xa = this.laneX(g.from) - LANE_W / 2 + 0.25, xb = this.laneX(g.to) + LANE_W / 2 - 0.25;
      const [ax, ay] = this.P(xa, top, z), [bx, by] = this.P(xb, bot, z);
      const w = bx - ax, h = by - ay, hh = g.top ? h * (head / (top - bot)) * 1.6 : 0;
      // 上方小字（平面／高架）：淺褐色條
      if (hh) { ctx.fillStyle = '#e9c48c'; roundRect(ctx, ax, ay, w, hh, Math.max(1.5, w * 0.02)); ctx.fill(); }
      // 主牌：綠底白框
      ctx.fillStyle = '#0b7a3b'; roundRect(ctx, ax, ay + hh, w, h - hh, Math.max(1.5, w * 0.02)); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = Math.max(1, w * 0.015);
      roundRect(ctx, ax + 1.5, ay + hh + 1.5, w - 3, h - hh - 3, Math.max(1.5, w * 0.02)); ctx.stroke();
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const fit = (t, max, size) => { ctx.font = `800 ${size}px system-ui, sans-serif`; const tw = ctx.measureText(t).width; return tw > max ? size * max / tw : size; };
      let fs;
      if (hh) { fs = fit(g.top, w * 0.9, hh * 0.8); ctx.font = `800 ${fs}px system-ui, sans-serif`; ctx.fillStyle = '#3b2a12'; ctx.fillText(g.top, ax + w / 2, ay + hh / 2 + 0.5); }
      const bh = h - hh;
      fs = fit(g.main, w * 0.88, bh * 0.34); ctx.font = `800 ${fs}px system-ui, sans-serif`;
      ctx.fillStyle = '#fff'; ctx.fillText(g.main, ax + w / 2, ay + hh + bh * 0.36);
      ctx.font = `900 ${Math.max(6, bh * 0.32)}px system-ui, sans-serif`;
      ctx.fillText(g.arrow, ax + w / 2, ay + hh + bh * 0.74);
    }
  }

  // 出口車道上方的綠色標誌（像現場門架上的出口牌）
  auxSign(aux) {
    const { ctx } = this;
    if (aux.kind === 'exit' && this.opts.openRoad) this.drawRamp(this.laneX(aux.from) - LANE_W / 2, this.laneX(aux.from + aux.n - 1) + LANE_W / 2);
    const z = 55, y0 = 5.4, y1 = 7.0;
    const xa = this.laneX(aux.from) - LANE_W / 2 + 0.3, xb = this.laneX(aux.from + aux.n - 1) + LANE_W / 2 - 0.3;
    // 門架柱子與橫桿
    const [px] = this.P(xb + 0.8, 0, z);
    this.quad([xb + 0.7, 0, z], [xb + 0.95, 0, z], [xb + 0.95, y1, z], [xb + 0.7, y1, z], 'rgba(120,125,130,0.9)');
    this.quad([xa - 0.2, y1 - 0.15, z], [xb + 0.95, y1 - 0.15, z], [xb + 0.95, y1, z], [xa - 0.2, y1, z], 'rgba(120,125,130,0.9)');
    const [ax, ay] = this.P(xa, y1, z), [bx, by] = this.P(xb, y0, z);
    ctx.fillStyle = '#0b7a3b';
    roundRect(ctx, ax, ay, bx - ax, by - ay, Math.max(2, (bx - ax) * 0.04)); ctx.fill();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = Math.max(1, (bx - ax) * 0.02);
    roundRect(ctx, ax + 2, ay + 2, bx - ax - 4, by - ay - 4, Math.max(2, (bx - ax) * 0.03)); ctx.stroke();
    const label = aux.kind === 'exit' ? '出口 ↘' : aux.kind === 'merge' ? '匯入 ↖' : '輔助車道';
    ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `900 ${Math.max(8, (by - ay) * 0.55)}px system-ui, sans-serif`;
    ctx.fillText(label, (ax + bx) / 2, (ay + by) / 2);
    void px;
  }

  // 地面上的字（例如「路肩」）：依透視壓扁
  roadText(text, x, z, color) {
    const { ctx } = this;
    const [sx, sy] = this.P(x, 0, z);
    const [ex] = this.P(x + LANE_W * 0.42, 0, z);
    const size = Math.max(6, (ex - sx) * 0.95);
    const [, sy2] = this.P(x, 0, z + 2.2);
    const squash = Math.max(0.12, Math.min(1, (sy - sy2) / size));
    ctx.save();
    ctx.translate(sx, sy); ctx.scale(1, squash);
    ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    ctx.font = `900 ${size}px system-ui, sans-serif`;
    ctx.fillText(text, 0, 0);
    ctx.restore();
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
      if (this.opts.shoulder && this.opts.shoulderClosed && i === n - 1) {
        // 路肩沒開放：淡紅色框，不寫字
        ctx.fillStyle = 'rgba(239,68,68,0.30)'; roundRect(ctx, x, y, bw, bh, 9); ctx.fill();
        ctx.strokeStyle = 'rgba(239,68,68,0.7)'; ctx.lineWidth = 2; roundRect(ctx, x, y, bw, bh, 9); ctx.stroke();
        continue;
      }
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
      const isSh = this.opts.shoulder && i === n - 1;
      ctx.font = `700 ${small}px system-ui, sans-serif`; ctx.fillStyle = isSh ? '#fbbf24' : lv?.color || '#ccc';
      const kk = this.opts.kinds?.[i];
      const isAx = kk ? kk !== 'M' && kk !== 'S' : this.opts.aux && i >= this.opts.aux.from && i < this.opts.aux.from + this.opts.aux.n && !isSh;
      const axName = kk ? { X: '出口車道', E: '匯入車道', A: '縮減車道', B: '往國3' }[kk] : this.opts.aux?.kind === 'exit' ? '出口車道' : '加速車道';
      if (isAx) ctx.fillStyle = kk === 'B' ? '#93c5fd' : kk === 'A' ? '#fcd34d' : '#86efac';
      ctx.fillText(isSh ? '路肩開放' : isAx ? axName : lv?.label || '無資料', cx, y + bh - 7);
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
// 夜景：Android Auto 有給車機日夜模式（跟大燈連動）就照車機；沒有就看時間
function isNight() {
  if (typeof window !== 'undefined' && typeof window.__carDark === 'boolean') return window.__carDark;
  const h = new Date().getHours(); return h < 6 || h >= 18;
}
function prng(seed) { let x = (seed * 9301 + 49297) % 233280 || 1; return () => { x = (x * 16807) % 2147483647; return (x - 1) / 2147483646; }; }

// ── 各隧道內部風格（依實際隧道的大致樣貌仿真：照明色溫、壁面、風機等）──
const TUNNEL_BASE = {
  light: [255, 246, 214], lightType: 'lamp', tile: [205, 203, 192], tileTop: 3.2, upper: [120, 117, 108], arch: [70, 68, 63],
  curb: [120, 118, 110], fog: [26, 23, 17], exit: ['#fff7da', '#7a6a45', '#0b0a08'], stripe: null, fans: true, exitEvery: 90, kmPlates: false,
};
const TUNNEL_STYLES = {
  // 雪山隧道：長隧道、冷白 LED 連續燈帶、淺色壁板加藍色色帶、沒有噴流風機（豎井通風）、距離標示牌
  'n5-hsuehshan': { light: [226, 238, 255], lightType: 'strip', tile: [208, 214, 220], tileTop: 3.1, upper: [112, 118, 126], arch: [64, 68, 74], fog: [16, 20, 28], exit: ['#eef6ff', '#55657a', '#070a10'], stripe: '#3b82f6', fans: false, exitEvery: 70, kmPlates: true },
  // 國 5 北段短隧道：白光燈具、米白磁磚、噴流風機
  'n5-pengshan': { light: [250, 246, 232], tile: [210, 206, 194] },
  'n5-shiding': { light: [250, 246, 232], tile: [210, 206, 194] },
  'n5-wutu': { light: [250, 246, 232], tile: [210, 206, 194] },
  // 國 3 北部三車道隧道：暖色照明、黃灰色磁磚、噴流風機
  'n3-fude': { light: [255, 206, 140], lightType: 'sodium', tile: [204, 194, 172], upper: [112, 104, 92], arch: [62, 58, 52], fog: [30, 22, 12], exit: ['#fff1cf', '#7a5e35', '#0c0906'] },
  'n3-muzha': { light: [255, 206, 140], lightType: 'sodium', tile: [204, 194, 172], upper: [112, 104, 92], arch: [62, 58, 52], fog: [30, 22, 12], exit: ['#fff1cf', '#7a5e35', '#0c0906'] },
  'n3-xindian': { light: [255, 230, 190], tile: [206, 200, 186] },
  'n3-zhonghe': { light: [255, 230, 190], tile: [206, 200, 186] },
};
function tunnelStyle(id) { return { ...TUNNEL_BASE, ...(TUNNEL_STYLES[id] || {}) }; }

// ── 各路線沿線景觀 ──
// far：遠景（city 城市天際線／plain 平原／hills 丘陵／mountain 山區／yilan 蘭陽平原／coast 海岸）
// median：中央分隔（glare 防眩板／shrub 寬綠帶灌木／jersey 純護欄）
// right：右側（guard 護欄／soundwall 隔音牆／parapet 高架護牆／slope 邊坡）
// lights：median 中央高燈／right 右側路燈／none；gantry：門架標誌
function roadStyle(scene) {
  const st = roadStyleBase(scene);
  // 在高架上：兩側都是混凝土護牆（中間是空的，對向在另一座橋上）、遠景是城市、不畫地面細節
  if (scene?.elevated) return { ...st, elevated: true, right: 'parapet', median: 'parapet', far: st.far === 'coast' ? 'coast' : 'city', ground: 'city', lights: 'right', overhead: false };
  // 平面道路在高架橋下方（例如國1 汐止～五股、五股～楊梅）：上方畫高架橋與橋墩
  if (scene?.overhead) return { ...st, overhead: true, lights: 'median' };
  return st;
}
function roadStyleBase(scene) {
  const road = scene?.road || '', km = scene?.km ?? 0, dir = scene?.dir || 'S';
  const num = (road.match(/\d+/) || [0])[0];
  const seed = (Number(num) * 131 + (dir === 'S' ? 3 : 7)) % 9973 || 1; // 不隨里程變（開車時遠景不會突然換）
  const base = { far: 'plain', ground: 'grass', median: 'glare', right: 'guard', lights: 'right', gantry: true, seed };
  if (road.startsWith('國道1號')) {
    const city = km < 60 || (km > 160 && km < 200) || km > 330;
    return city ? { ...base, far: 'city', ground: 'city', right: 'soundwall', lights: 'median' } : { ...base, lights: 'median' };
  }
  if (road.startsWith('國道3號')) {
    const city = km < 40;
    return { ...base, far: city ? 'hills' : 'hills', ground: 'grass', median: 'shrub', right: city ? 'soundwall' : 'slope' };
  }
  if (road.startsWith('國道5號')) {
    return km < 28 ? { ...base, far: 'mountain', ground: 'forest', median: 'jersey', right: 'slope', lights: 'none', gantry: false }
      : { ...base, far: 'yilan', ground: 'paddy', median: 'glare' };
  }
  if (road.startsWith('國道6號')) return { ...base, far: 'mountain', ground: 'forest', median: 'jersey', right: 'slope', lights: 'none' };
  if (road.startsWith('國道')) return { ...base, far: 'hills', median: 'glare' };
  if (road.startsWith('台61')) return { ...base, far: 'coast', ground: 'coast', median: 'jersey', right: 'guard', seaSide: dir === 'S' ? 1 : -1, windmills: true, gantry: false };
  if (/^台(6[2-8]|7[2-8]|8[2-8])/.test(road)) return { ...base, far: 'city', ground: 'city', median: 'jersey', right: 'parapet', soundwall: true, lights: 'median' };
  return base;
}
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
