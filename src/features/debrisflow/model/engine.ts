import {
  DF_H,
  DF_W,
  PRESETS,
  RHO_SOLID,
  NOMINAL_SLURRY_DENSITY,
  type DfBudget,
  type DfConfig,
  type DfEvent,
  type DfParticle,
  type DfRun,
  type DfSnapshot,
  type RunKey,
} from "./types";
import { boundaryKind, type Geometry } from "./geometry";

export const SIM_DT = 0.3; // 每个动画步对应的模拟秒数
const G = 9.81;
const FLOW_C = 8.5; // 扩散波流速系数（Manning 当量）
const FLOW_VMAX = 3.6;
const GATE_SEEP_COND = 0.02; // 完全堵口时的渗流过流系数（仅孔隙渗流）
const MAX_GATE_LODGE = 26; // 沟口石堆容量：超出的粗粒停在堆前沉积

// ---------- 随机数 ----------
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function nextRand(run: DfRun) {
  run.rngState = (run.rngState + 0x6d2b79f5) | 0;
  let t = Math.imul(run.rngState ^ (run.rngState >>> 15), 1 | run.rngState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// ---------- 配料：同一套可动碎石（同种子），总质量相同、含水比不同 ----------
export function generateParticles(cfg: DfConfig, geom: Geometry): DfParticle[] {
  const rnd = mulberry32(cfg.seed);
  const particles: DfParticle[] = [];
  let maxD = 0;
  let maxId = 0;
  const y0 = 7;
  const y1 = 33;
  for (let id = 0; id < cfg.gravelCount; id++) {
    const u = rnd();
    // 偏细粒的级配：大量小碎石 + 少量大块
    const d = 0.35 + (cfg.gravelMaxD - 0.35) * Math.pow(u, 1.7);
    // 沿主沟物源段拉长分布（流团沿沟排布），横向按三角分布集中在槽心水膜内
    const y = y0 + (y1 - y0) * Math.pow(rnd(), 0.92);
    const cx = geom.cx(y);
    const half = geom.mainHalf(y, cfg.mouthWidth);
    const across = (rnd() + rnd() - 1) * half * 0.78;
    const x = cx + across + (rnd() - 0.5) * 0.4;
    const mass = RHO_SOLID * (Math.PI / 6) * d * d * d;
    if (d > maxD) {
      maxD = d;
      maxId = id;
    }
    particles.push({
      id,
      d,
      r: d / 2,
      mass,
      x,
      y,
      vx: 0,
      vy: 0,
      state: "queued",
      tone: rnd(),
      keyStone: false,
      anchored: false,
      lodgeT: null,
    });
  }
  if (particles[maxId]) particles[maxId].keyStone = true;
  return particles;
}

function composition(cfg: DfConfig, particles: DfParticle[], waterShare: number) {
  const mc = particles.reduce((s, p) => s + p.mass, 0);
  const slurryMass = cfg.slurryVolume * NOMINAL_SLURRY_DENSITY;
  // 保证两种含水比下细料质量非负（极端配料时抬升总质量；A 低固相约束更强）
  const m0 = Math.max(mc + slurryMass, mc / (1 - waterShare) + 40);
  const water = waterShare * m0;
  const fine = m0 - water - mc;
  return { m0, water, fine, coarse: mc };
}

// 屈服应力经验式（随体积含沙量急增，体现颗粒相互支撑）
export function yieldStressFor(cv: number) {
  return 300 + 120000 * Math.pow(Math.max(0, cv), 3.0);
}

export function createRun(key: RunKey, cfg: DfConfig, geom: Geometry): DfRun {
  const preset = PRESETS[key];
  const particles = generateParticles(cfg, geom);
  const comp = composition(cfg, particles, preset.waterShare);

  const run: DfRun = {
    key,
    preset,
    cfg,
    z: geom.z, // 共享只读地形
    w: new Float64Array(geom.W * geom.H),
    f: new Float64Array(geom.W * geom.H),
    fd: new Float64Array(geom.W * geom.H),
    flowX: new Float32Array(geom.W * geom.H),
    flowY: new Float32Array(geom.W * geom.H),
    particles,
    gate: {
      blocked: false,
      lodgedIds: [],
      keyId: null,
      seepFlux: 0,
      throughFlux: 0,
      head: 0,
      openFrac: 1,
      manualBreach: false,
    },
    events: [],
    ledger: {
      initWater: comp.water,
      initFine: comp.fine,
      initCoarse: comp.coarse,
      totalMass: comp.m0,
      outWater: 0,
      outFine: 0,
      outCoarse: 0,
      removedCoarse: 0,
      mainWaterOut: 0,
      mainFineOut: 0,
      mainCoarseOut: 0,
      sideWaterOut: 0,
      sideFineOut: 0,
      sideCoarseOut: 0,
    },
    time: 0,
    eventSeq: 0,
    rngState: (cfg.seed ^ (key === "A" ? 0x9e3779b9 : 0x85ebca6b)) >>> 0,
    started: false,
    startupT: null,
    yieldStress: 0,
    drivingStress: 0,
    yieldTimeConst: 2 + 40 * 0.47 * 0.47,
    cvInitial: 0,
    massWater: comp.water,
    massFine: comp.fine,
    massCoarse: comp.coarse,
    totalMass: comp.m0,
    waterFrontY: 0,
    fineFrontY: 0,
    coarseFrontY: 0,
    sideWater: 0,
    sideDivertVol: 0,
    sideDivertBlockVol: 0,
    seepTotal: 0,
    flags: {},
  };

  // 初始泥水场沿主沟物源段铺成平缓拉长的带状流团（降低峰值水头，避免越岸漫流）
  const yA = 6;
  const yB = 35;
  const weights = new Float64Array(geom.W * geom.H);
  const fineW = new Float64Array(geom.W * geom.H);
  let sumW = 0;
  let sumF = 0;
  for (let iy = 0; iy < geom.H; iy++) {
    for (let ix = 0; ix < geom.W; ix++) {
      const x = ix + 0.5;
      const y = iy + 0.5;
      if (y < yA || y > yB) continue;
      const t = (y - yA) / (yB - yA);
      const longProf = Math.pow(Math.sin(Math.PI * Math.max(0, Math.min(1, t))), 0.55);
      const cx = geom.cx(y);
      const half = geom.mainHalf(y, cfg.mouthWidth);
      const dx = Math.abs(x - cx);
      const crossProf = Math.pow(Math.max(0, 1 - Math.pow(dx / (half * 0.92), 2)), 0.7);
      const prof = longProf * crossProf;
      if (prof > 0) {
        const i = iy * geom.W + ix;
        weights[i] = prof;
        fineW[i] = Math.pow(prof, 1.25);
        sumW += prof;
        sumF += fineW[i];
      }
    }
  }
  for (let i = 0; i < weights.length; i++) {
    if (weights[i] > 0) {
      run.w[i] = (comp.water * weights[i]) / sumW;
      run.f[i] = (comp.fine * fineW[i]) / sumF;
    }
  }

  const vc = comp.coarse / RHO_SOLID;
  const vf = comp.fine / RHO_SOLID;
  const vw = comp.water; // rho=1
  run.cvInitial = (vc + vf) / (vw + vf + vc);
  run.yieldStress = yieldStressFor(run.cvInitial);
  // 驱动应力：流团峰值厚度（约 1.8 倍平均）× 物源段坡度
  const area = 340;
  const hMean = (vw + vf + vc) / area;
  const hPeak = hMean * 1.8;
  const sSrc = 0.14;
  const rhoBulk = comp.m0 / (vw + vf + vc);
  run.drivingStress = rhoBulk * 1000 * G * hPeak * sSrc;
  run.yieldTimeConst = 2 + 42 * run.cvInitial * run.cvInitial;

  return run;
}

// ---------- 事件 ----------
function emit(
  run: DfRun,
  type: DfEvent["type"],
  label: string,
  detail?: string,
  x?: number,
  y?: number,
  particleId?: number,
): DfEvent {
  const ev: DfEvent = {
    id: run.eventSeq++,
    t: run.time,
    type,
    run: run.key,
    label,
    detail,
    x,
    y,
    particleId,
  };
  run.events.push(ev);
  return ev;
}

// ---------- 快照 / 预算 ----------
export function cloneSnapshot(run: DfRun): DfSnapshot {
  return {
    time: run.time,
    w: run.w.slice(),
    f: run.f.slice(),
    fd: run.fd.slice(),
    flowX: run.flowX.slice(),
    flowY: run.flowY.slice(),
    particles: run.particles.map((p) => ({ ...p })),
    gate: { ...run.gate, lodgedIds: [...run.gate.lodgedIds] },
    events: run.events.map((e) => ({ ...e })),
    ledger: { ...run.ledger },
    flags: { ...run.flags },
    started: run.started,
    startupT: run.startupT,
    yieldStress: run.yieldStress,
    drivingStress: run.drivingStress,
    cvInitial: run.cvInitial,
    massWater: run.massWater,
    massFine: run.massFine,
    massCoarse: run.massCoarse,
    totalMass: run.totalMass,
    waterFrontY: run.waterFrontY,
    fineFrontY: run.fineFrontY,
    coarseFrontY: run.coarseFrontY,
    sideWater: run.sideWater,
    sideDivertVol: run.sideDivertVol,
    sideDivertBlockVol: run.sideDivertBlockVol,
    seepTotal: run.seepTotal,
  };
}

export function snapshotBudget(s: DfSnapshot): DfBudget {
  let water = 0;
  let fine = 0;
  for (let i = 0; i < s.w.length; i++) {
    water += s.w[i];
    fine += s.f[i] + s.fd[i];
  }
  let coarse = 0;
  for (const p of s.particles) {
    if (p.state !== "removed" && p.state !== "exited") coarse += p.mass;
  }
  const l = s.ledger;
  const out = l.outWater + l.outFine + l.outCoarse + l.removedCoarse;
  const stored = water + fine + coarse;
  return {
    waterStored: water,
    fineStored: fine,
    coarseStored: coarse,
    solidStored: fine + coarse,
    totalStored: stored,
    residual: l.totalMass - stored - out,
  };
}

// ---------- 流速场（供粒子与箭头） ----------
function updateFlowField(run: DfRun, geom: Geometry) {
  const W = geom.W;
  const H = geom.H;
  const { z, w, flowX, flowY } = run;
  for (let iy = 0; iy < H; iy++) {
    for (let ix = 0; ix < W; ix++) {
      const i = iy * W + ix;
      const depth = Math.max(w[i], 0.02);
      const eta = z[i] + w[i];
      let dx = 0;
      let dy = 0;
      let wsum = 0;
      let maxD = 0;
      const tryN = (j: number | null, dirX: number, dirY: number) => {
        if (j === null) return;
        const d = eta - (z[j] + w[j]);
        if (d > 0.02) {
          const wt = Math.pow(d, 1.2);
          dx += dirX * wt;
          dy += dirY * wt;
          wsum += wt;
          if (d > maxD) maxD = d;
        }
      };
      tryN(ix > 0 ? i - 1 : null, -1, 0);
      tryN(ix < W - 1 ? i + 1 : null, 1, 0);
      tryN(iy > 0 ? i - W : null, 0, -1);
      tryN(iy < H - 1 ? i + W : null, 0, 1);
      if (wsum > 0 && w[i] > 1e-4) {
        const speed = Math.min(FLOW_VMAX, FLOW_C * Math.pow(depth, 2 / 3) * Math.sqrt(maxD));
        const mob = run.key === "B" ? 0.55 : 1;
        flowX[i] = (dx / wsum) * speed * mob;
        flowY[i] = (dy / wsum) * speed * mob;
      } else {
        flowX[i] = 0;
        flowY[i] = 0;
      }
    }
  }
}

function sampleFlow(run: DfRun, x: number, y: number) {
  const ix = Math.max(0, Math.min(DF_W - 1, Math.floor(x)));
  const iy = Math.max(0, Math.min(DF_H - 1, Math.floor(y)));
  const i = iy * DF_W + ix;
  return { x: run.flowX[i], y: run.flowY[i], speed: Math.hypot(run.flowX[i], run.flowY[i]) };
}

// ---------- 水量 / 细料保守路由 ----------
function routeWater(run: DfRun, geom: Geometry, dt: number) {
  const W = geom.W;
  const H = geom.H;
  const { w, f } = run;
  const sub = 2;
  const h = dt / sub;
  let gateVol = 0;
  const gateFlag = geom.gateEdgeFlag;

  for (let step = 0; step < sub; step++) {
    for (let iy = 0; iy < H; iy++) {
      for (let ix = 0; ix < W; ix++) {
        const i = iy * W + ix;
        const wi = w[i];
        if (wi <= 1e-5) continue;
        const etaI = run.z[i] + wi;
        // 四个方向：邻接索引；域边界仅主沟南口与侧沟东口为开口，其余按无流边界
        const edgeKind = boundaryKind(geom, ix, iy);
        const openBoundary = edgeKind !== "other";
        const dirs: { j: number | null; dx: number; dy: number; ghost: boolean; gate: boolean }[] = [
          { j: ix > 0 ? i - 1 : null, dx: -1, dy: 0, ghost: ix === 0 && openBoundary, gate: false },
          { j: ix < W - 1 ? i + 1 : null, dx: 1, dy: 0, ghost: ix === W - 1 && openBoundary, gate: false },
          { j: iy > 0 ? i - W : null, dx: 0, dy: -1, ghost: iy === 0 && openBoundary, gate: false },
          {
            j: iy < H - 1 ? i + W : null,
            dx: 0,
            dy: 1,
            ghost: iy === H - 1 && openBoundary,
            gate: gateFlag[i] === 1,
          },
        ];
        type Edge = { d: number; q: number; j: number | null; ghost: boolean; gate: boolean };
        const edges: Edge[] = [];
        let qSum = 0;
        for (const d0 of dirs) {
          if (d0.j === null && !d0.ghost) continue; // 封闭边界：无通量
          let etaN: number;
          if (d0.j !== null) etaN = run.z[d0.j] + w[d0.j];
          else etaN = run.z[i] - 0.25; // 开口边界幽灵水面
          const d = etaI - etaN;
          if (d <= 1e-4) continue;
          const depth = Math.max(wi, 0.05);
          let v = Math.min(FLOW_VMAX, FLOW_C * Math.pow(depth, 2 / 3) * Math.sqrt(d));
          // 高固相稠流：水被颗粒骨架裹挟，液相输移速度与整体流团同量级
          if (run.key === "B") v *= 0.5;
          // 沟外山坡糙率大：逸出槽外的薄层水近似滞流，保持流团主要在沟内运动
          const cellX = ix + 0.5;
          const cellY = iy + 0.5;
          const inChannel =
            geom.sideMask[i] === 1 ||
            Math.abs(cellX - geom.cx(cellY)) <= geom.mainHalf(cellY, geom.mouthHalf) * 1.08;
          if (!inChannel) v *= 0.1;
          let cond = 1;
          if (d0.gate) {
            cond = run.gate.blocked ? GATE_SEEP_COND + (1 - GATE_SEEP_COND) * run.gate.openFrac : 1;
          }
          if (!run.started) cond *= 0.05; // 屈服前水被锁在稠流团内，仅微量调整
          v *= cond;
          const q = v * wi; // 单宽流量 × 格宽 1 m
          qSum += q;
          edges.push({ d, q, j: d0.j, ghost: d0.ghost, gate: d0.gate });
        }
        if (edges.length === 0) continue;
        const volDes = qSum * h;
        const scale = volDes > wi ? wi / volDes : 1; // 不得抽干单元格
        const conc = f[i] / wi;
        for (const e of edges) {
          const vol = e.q * h * scale;
          if (vol <= 0) continue;
          const fmoved = conc * vol;
          if (e.j !== null) {
            w[i] -= vol;
            w[e.j] += vol;
            f[i] -= fmoved;
            f[e.j] += fmoved;
          } else if (e.ghost) {
            // 从主沟南口 / 侧沟东口流出计算域
            w[i] -= vol;
            f[i] -= fmoved;
            run.ledger.outWater += vol;
            run.ledger.outFine += fmoved;
            const kind = boundaryKind(geom, ix, iy);
            if (kind === "main") {
              run.ledger.mainWaterOut += vol;
              run.ledger.mainFineOut += fmoved;
            } else if (kind === "side") {
              run.ledger.sideWaterOut += vol;
              run.ledger.sideFineOut += fmoved;
            }
          }
          if (e.gate) gateVol += vol;
        }
      }
    }
  }
  run.gate.throughFlux = gateVol / dt;
  run.gate.seepFlux = run.gate.blocked ? run.gate.throughFlux : 0;
  if (run.gate.blocked) run.seepTotal += gateVol;
}

// ---------- 侧沟鞍部漫溢（宽顶堰公式，保守地把主沟壅水导入侧沟） ----------
function routeSideOverflow(run: DfRun, geom: Geometry, dt: number) {
  const saddle = geom.saddle;
  if (!saddle || saddle.from.length === 0 || saddle.to.length === 0) return;
  const gauge = saddle.gauge.length > 0 ? saddle.gauge : saddle.from;
  let etaUp = -Infinity;
  for (const i of gauge) {
    if (run.w[i] > 0.08) etaUp = Math.max(etaUp, run.z[i] + run.w[i]);
  }
  if (etaUp === -Infinity) return;
  const head = etaUp - saddle.crestZ;
  if (head <= 0.03) return;
  // 宽顶堰 Q = C * b * sqrt(g) * h^(3/2)
  const q = 0.42 * saddle.width * Math.sqrt(G) * Math.pow(head, 1.5);
  let vol = q * dt;
  const avail = saddle.from.reduce((s, i) => s + run.w[i], 0);
  if (avail <= 1e-6) return;
  vol = Math.min(vol, avail * 0.5);
  if (vol <= 1e-6) return;
  let fineMoved = 0;
  for (const i of saddle.from) {
    const take = (vol * run.w[i]) / avail;
    if (take <= 0) continue;
    const conc = run.f[i] / Math.max(run.w[i], 1e-9);
    run.w[i] -= take;
    const fm = conc * take;
    run.f[i] -= fm;
    fineMoved += fm;
  }
  const perW = vol / saddle.to.length;
  const perF = fineMoved / saddle.to.length;
  for (const j of saddle.to) {
    run.w[j] += perW;
    run.f[j] += perF;
  }
  run.sideDivertVol += vol;
  if (run.gate.blocked) run.sideDivertBlockVol += vol;
}

// ---------- 细料沉降 / 再悬浮 ----------
function settleFine(run: DfRun, geom: Geometry, dt: number) {
  const W = geom.W;
  const H = geom.H;
  const { f, fd, flowX, flowY } = run;
  for (let i = 0; i < W * H; i++) {
    const speed = Math.hypot(flowX[i], flowY[i]);
    if (f[i] > 1e-6) {
      const slow = Math.max(0, 1 - speed / 0.9);
      const rate = 0.012 + 0.22 * slow;
      const dep = f[i] * Math.min(1, rate * dt);
      f[i] -= dep;
      fd[i] += dep;
    }
    if (fd[i] > 1e-6 && speed > 1.1) {
      const ent = fd[i] * Math.min(1, 0.5 * dt * Math.max(0, Math.min(1, (speed - 1.1) / 1.6)));
      fd[i] -= ent;
      f[i] += ent;
    }
  }
}

// ---------- 沟口架桥 / 堵口 ----------
function jamNeed(geom: Geometry) {
  return Math.max(3, Math.round(geom.mouthWidth * 0.7));
}

function lodgeAtGate(run: DfRun, geom: Geometry, p: DfParticle, xc: number, asKey: boolean) {
  p.state = "lodged";
  p.vx = 0;
  p.vy = 0;
  p.lodgeT = run.time;
  const g = run.gate;
  if (!g.lodgedIds.includes(p.id)) g.lodgedIds.push(p.id);
  const k = g.lodgedIds.length - 1;
  if (asKey || p.keyStone) {
    g.keyId = p.id;
    p.x = geom.mouthX + (nextRand(run) - 0.5) * 0.3;
    p.y = geom.mouthY - 0.4;
  } else {
    const cols = 6;
    const col = k % cols;
    const row = Math.floor(k / cols);
    const spreadX = geom.mouthHalf * 1.05 + Math.min(row, 7) * 0.26;
    p.x = geom.mouthX + (col / (cols - 1) - 0.5) * 2 * spreadX + (nextRand(run) - 0.5) * 0.35;
    p.y = geom.mouthY - 0.3 - row * 0.52 + (nextRand(run) - 0.5) * 0.18;
  }
}

function formBlockIfReady(run: DfRun, geom: Geometry) {
  const g = run.gate;
  if (g.blocked || g.manualBreach) return;
  const lodged = run.particles.filter((p) => p.state === "lodged");
  const totalD = lodged.reduce((s, p) => s + p.d, 0);
  if (lodged.length >= jamNeed(geom) && totalD >= geom.mouthWidth * 0.7) {
    g.blocked = true;
    g.openFrac = 0;
    if (g.keyId === null) {
      const biggest = lodged.reduce((a, b) => (b.d > a.d ? b : a), lodged[0]);
      if (biggest) g.keyId = biggest.id;
    }
    const key = run.particles.find((p) => p.id === g.keyId);
    emit(
      run,
      "blocked",
      `${run.preset.short} 工况：沟口堵口形成`,
      `碎石在 ${geom.mouthWidth.toFixed(1)} m 窄口架桥，已滞留 ${lodged.length} 块（关键石 #${g.keyId ?? "?"}），出口被流团自身粗粒封堵`,
      geom.mouthX,
      geom.mouthY - 0.5,
      g.keyId ?? undefined,
    );
    void key;
  }
}

function breachGateByPressure(run: DfRun, geom: Geometry) {
  const g = run.gate;
  g.blocked = false;
  g.openFrac = 1;
  g.naturalBreachAt = run.time;
  for (const id of g.lodgedIds) {
    const p = run.particles.find((q) => q.id === id);
    if (p && p.state === "lodged") {
      p.state = "moving";
      p.vy = 1.1 + nextRand(run) * 0.6;
      p.vx = (nextRand(run) - 0.5) * 0.8;
    }
  }
  g.lodgedIds = [];
  g.keyId = null;
  emit(run, "restart", `${run.preset.short} 工况：堵口水压溃决，流团再起动`, "上游水头超过石堆拱支撑强度，堵口垮塌，滞留粗粒重新向下运动", geom.mouthX, geom.mouthY);
  void geom;
}

// 人工移走一块堵口物（暂停状态下调用）
export function applyRemoval(run: DfRun, geom: Geometry, particleId: number): boolean {
  const p = run.particles.find((q) => q.id === particleId);
  if (!p || p.state === "removed" || p.state === "exited") return false;
  const wasGate = run.gate.lodgedIds.includes(p.id) || p.state === "lodged";
  p.state = "removed";
  p.vx = 0;
  p.vy = 0;
  run.ledger.removedCoarse += p.mass;
  run.gate.lodgedIds = run.gate.lodgedIds.filter((id) => id !== p.id);
  if (run.gate.keyId === p.id) run.gate.keyId = null;
  emit(
    run,
    "intervene",
    `${run.preset.short} 工况：人工移开堵口物 #${p.id}`,
    `移走 ${p.d.toFixed(2)} m 碎石（${p.mass.toFixed(1)} t）；已沉积粗粒保留原位，剩余物质行程将随缺口改变`,
    p.x,
    p.y,
    p.id,
  );

  if (wasGate && run.gate.blocked) {
    const remaining = run.particles.filter((q) => q.state === "lodged");
    const isKey = p.keyStone || run.gate.keyId === null;
    const archHolds = remaining.length >= Math.max(2, jamNeed(geom) - 1);
    run.gate.openFrac = Math.max(0.08, Math.min(1, 1 - remaining.reduce((s, q) => s + q.d, 0) / (geom.mouthWidth * 1.05)));
    if (!archHolds || isKey) {
      // 拱支撑破坏：打开持久缺口；其余堵口粗粒转为沉积并锚定（位置不动）
      run.gate.blocked = false;
      run.gate.openFrac = 1;
      run.gate.manualBreach = true;
      for (const q of remaining) {
        q.state = "deposited";
        q.anchored = true;
        q.vx = 0;
        q.vy = 0;
      }
      run.gate.lodgedIds = [];
      run.gate.keyId = null;
      run.flags.awaitInterventionRestart = true;
    }
  }
  return true;
}

function handleGateCrossing(run: DfRun, geom: Geometry, p: DfParticle, xc: number) {
  const g = run.gate;
  const within = Math.abs(xc - geom.mouthX) <= geom.mouthHalf + p.r * 0.6;
  if (!within) {
    // 撞到口门岸壁：退回并损失法向速度
    p.y = geom.mouthY - 0.6;
    p.vy = -Math.abs(p.vy) * 0.15;
    p.vx *= -0.4;
    return;
  }
  // 稀性 A：水大速快，碎石被持续带过窄口，不形成架桥堵口
  if (run.key === "A") return;
  // 人工破口后保持缺口：剩余物质直接通过，不再重新架堵
  if (g.manualBreach) return;
  if (g.blocked) {
    if (g.lodgedIds.length >= MAX_GATE_LODGE) {
      // 口门石堆已具规模：后续粗粒无法过口，停在石堆前就地沉积
      p.state = "deposited";
      p.vx = 0;
      p.vy = 0;
      p.x = Math.max(geom.mouthX - geom.mouthHalf, Math.min(geom.mouthX + geom.mouthHalf, xc));
      p.y = geom.mouthY - 1.4 - nextRand(run) * 1.0;
      return;
    }
    lodgeAtGate(run, geom, p, xc, false);
    formBlockIfReady(run, geom);
    return;
  }
  // 高固相 B：达到架桥粒径的块石在窄口滞留，累计成拱
  const jamStoneD = Math.max(0.85, geom.mouthWidth * 0.2);
  if (p.keyStone || p.d >= jamStoneD) {
    const asKey = p.keyStone && g.keyId === null;
    lodgeAtGate(run, geom, p, xc, asKey);
    formBlockIfReady(run, geom);
  }
  // 小颗粒随流通过
}

function stepParticles(run: DfRun, geom: Geometry, dt: number) {
  const { W, H } = geom;

  // 沟口上游水深（口门范围内 rows 55..59 的最大水深），用于溃决判定与显示
  const gx0 = Math.max(0, Math.floor(geom.mouthX - geom.mouthHalf - 0.5));
  const gx1 = Math.min(W - 1, Math.ceil(geom.mouthX + geom.mouthHalf + 0.5));
  let head = 0;
  for (let iy = 55; iy <= 59; iy++) {
    for (let ix = gx0; ix <= gx1; ix++) {
      head = Math.max(head, run.w[iy * W + ix]);
    }
  }
  run.gate.head = Math.max(0, head);
  if (run.gate.blocked) {
    const n = run.gate.lodgedIds.length;
    const breachHead = 1.7 + 0.12 * n + (run.gate.keyId !== null ? 0.4 : 0);
    if (run.gate.head > breachHead) breachGateByPressure(run, geom);
  }

  for (const p of run.particles) {
    if (p.state === "removed" || p.state === "exited" || p.state === "queued" || p.state === "lodged" || p.anchored) continue;

    if (p.state === "deposited") {
      const fl0 = sampleFlow(run, p.x, p.y);
      const entSpeed = 1.7 + 0.35 * p.d;
      if (fl0.speed > entSpeed) {
        p.state = "moving";
      } else {
        continue; // 已沉积粗粒保留当前位置
      }
    }

    const oldX = p.x;
    const oldY = p.y;
    const ix = Math.max(0, Math.min(W - 1, Math.floor(p.x)));
    const iy = Math.max(0, Math.min(H - 1, Math.floor(p.y)));
    const ci = iy * W + ix;
    const flX = run.flowX[ci];
    const flY = run.flowY[ci];

    // 床面坡度（中心差分）
    const zL = run.z[iy * W + Math.max(0, ix - 1)];
    const zR = run.z[iy * W + Math.min(W - 1, ix + 1)];
    const zU = run.z[Math.max(0, iy - 1) * W + ix];
    const zD = run.z[Math.min(H - 1, iy + 1) * W + ix];
    const sx = (zR - zL) / 2;
    const sy = (zD - zU) / 2;

    // 目标速度：水流携运（粗粒随粒径增大而滞后）+ 床面重力滚动
    const sizeLag =
      run.key === "B"
        ? Math.max(0.88, Math.min(1.06, 1.08 - 0.04 * p.d)) // 高固相：骨架整体推移，粒径差被支撑弱化
        : Math.max(0.55, Math.min(1.12, 1.2 - 0.24 * p.d)); // 低固相：粗粒明显滞后
    const slurryBoost = run.key === "B" ? 1.08 : 1.0;
    const adv = sizeLag * slurryBoost;
    const S = Math.hypot(sx, sy);
    const downX = -sx / (S + 1e-6);
    const downY = -sy / (S + 1e-6);
    const gravSpeed = Math.min(2.1, G * S * 0.95) * (run.key === "B" ? 1.05 : 0.9);
    // 高固相 B：沿沟方向的整体流团推移速度（颗粒相互支撑、同步运动）
    const plugSpeed = run.key === "B" ? Math.max(1.0, Math.min(2.0, 0.9 + 6.0 * S)) : 0;
    // 沟口堵口后，上游流团接近石堆时整体减速停积（屈服支撑被堵塞阻断）
    let stallScale = 1;
    if (run.key === "B" && run.gate.blocked && p.y < geom.mouthY) {
      const dUp = geom.mouthY - p.y;
      stallScale = 0.1 + 0.9 * Math.max(0, Math.min(1, (dUp - 2.5) / 11));
    }
    let targetVx = (flX * adv + downX * gravSpeed * 0.5) * stallScale;
    let targetVy = (flY * adv + downY * gravSpeed * 0.5) * stallScale;
    if (run.key === "B") {
      const wPlug = 0.7;
      targetVx = targetVx * (1 - wPlug) + downX * plugSpeed * wPlug * stallScale;
      targetVy = targetVy * (1 - wPlug) + downY * plugSpeed * wPlug * stallScale;
    }
    const kTrack = Math.min(1, dt * 3.2);
    p.vx += (targetVx - p.vx) * kTrack;
    p.vy += (targetVy - p.vy) * kTrack;
    const sp = Math.hypot(p.vx, p.vy);
    const cap = 4.0;
    if (sp > cap) {
      p.vx *= cap / sp;
      p.vy *= cap / sp;
    }

    p.x += p.vx * dt;
    p.y += p.vy * dt;

    // 岸壁软约束（地形槽 + 显式钳制）
    const cy = geom.cx(p.y);
    const half = geom.mainHalf(p.y, geom.mouthHalf) + p.r * 0.5;
    const dxg = p.x - cy;
    if (Math.abs(dxg) > half) {
      p.x = cy + Math.sign(dxg) * half;
      p.vx *= -0.3;
    }

    // 流出计算域：仅主沟南口 / 侧沟东口计为出流，其余边界钳回
    if (p.y > H + 0.4) {
      p.state = "exited";
      run.ledger.outCoarse += p.mass;
      run.ledger.mainCoarseOut += p.mass;
      continue;
    }
    if (p.x > W + 0.4 && Math.abs(p.y - geom.sideExitY) <= 7) {
      p.state = "exited";
      run.ledger.outCoarse += p.mass;
      run.ledger.sideCoarseOut += p.mass;
      continue;
    }
    if (p.y < -0.4 || p.x < -0.4 || p.x > W + 0.4) {
      p.x = Math.max(0.5, Math.min(W - 0.5, p.x));
      p.y = Math.max(0.5, Math.min(H - 0.5, p.y));
      p.vx *= -0.3;
      p.vy *= -0.3;
    }

    // 跨越沟口断面
    if (oldY < geom.mouthY && p.y >= geom.mouthY) {
      const denom = p.y - oldY || 1e-6;
      const tc = (geom.mouthY - oldY) / denom;
      const xc = oldX + (p.x - oldX) * tc;
      handleGateCrossing(run, geom, p, xc);
      if (p.state !== "moving") continue;
    }

    // 携沙能力不足且颗粒减速 -> 就地沉积（粗粒位置保留，不再被普通水流搬走）
    const flowSp = Math.hypot(flX, flY);
    const capacity = Math.max(
      flowSp * adv,
      gravSpeed * 0.7 * stallScale,
      run.key === "B" ? plugSpeed * 0.55 * stallScale : 0,
    );
    const settleNeed = (run.key === "B" ? 0.42 : 0.44) + 0.1 * p.d;
    if (capacity < settleNeed && Math.hypot(p.vx, p.vy) < 0.45) {
      p.state = "deposited";
      p.vx = 0;
      p.vy = 0;
    }
  }
}

// ---------- 过程事件检测 ----------
function detectEvents(run: DfRun, geom: Geometry) {
  const { W, H } = geom;
  let wf = 0;
  let ff = 0;
  let sideWater = 0;
  for (let iy = 0; iy < H; iy++) {
    for (let ix = 0; ix < W; ix++) {
      const i = iy * W + ix;
      const x = ix + 0.5;
      const y = iy + 0.5;
      if (geom.sideMask[i]) sideWater += run.w[i];
      const inMain = Math.abs(x - geom.cx(y)) <= geom.mainHalf(y, geom.mouthHalf) + 2.2;
      if (inMain) {
        if (run.w[i] > 0.08 && y > wf) wf = y;
        if (run.f[i] > 0.03 && y > ff) ff = y;
      }
    }
  }
  run.sideWater = sideWater;
  run.waterFrontY = wf;
  run.fineFrontY = ff;
  let cf = 0;
  for (const p of run.particles) {
    if (p.state !== "removed" && p.state !== "exited" && p.y > cf) cf = p.y;
  }
  run.coarseFrontY = cf;

  if (!run.flags.frontMouth && wf >= geom.mouthY - 0.5) {
    run.flags.frontMouth = true;
    emit(run, "frontMouth", `${run.preset.short} 工况：前缘到达沟口`, `水/泥前缘于 t=${run.time.toFixed(1)} s 抵达狭窄沟口断面`, geom.mouthX, geom.mouthY);
  }
  if (!run.flags.coarseMouth && cf >= geom.mouthY - 0.5) {
    run.flags.coarseMouth = true;
    emit(run, "coarseMouth", `${run.preset.short} 工况：粗粒到达沟口`, `可动碎石前缘抵达沟口（粗粒前缘 y=${cf.toFixed(1)}）`, geom.mouthX, geom.mouthY);
  }
  if (!run.flags.sorting && wf > 30 && cf > 26 && wf - cf >= 9) {
    run.flags.sorting = true;
    emit(
      run,
      "sorting",
      `${run.preset.short} 工况：粗细分选显现`,
      `水与细料前缘（y=${wf.toFixed(0)}）超前粗粒前缘（y=${cf.toFixed(0)}）约 ${(wf - cf).toFixed(0)} m：细料随水先行，粗粒滞后并沿途沉积`,
    );
  }
  if (!run.flags.seepage && run.gate.blocked && run.gate.seepFlux > 0.02) {
    run.flags.seepage = true;
    emit(run, "seepage", `${run.preset.short} 工况：水从堵口石堆渗过`, `堵口堆孔隙渗流 ${run.gate.seepFlux.toFixed(3)} m³/s，表层流被石堆阻滞`, geom.mouthX, geom.mouthY - 0.5);
  }
  // A 为稀流自然分叉（累计溢流量）；B 的侧沟分流是堵口壅水后的漫溢（只计堵口后水量）
  const diversionReady =
    run.key === "A" ? run.sideDivertVol > 1.0 : run.gate.blocked && run.sideDivertBlockVol > 0.8;
  if (!run.flags.diversion && diversionReady) {
    run.flags.diversion = true;
    emit(run, "diversion", `${run.preset.short} 工况：侧沟开始分流`, `主沟水位漫过侧沟口鞍部槛（${geom.intake.z.toFixed(2)} m），${run.key === "B" ? "堵口壅水后" : ""}累计溢入侧沟 ${run.sideDivertVol.toFixed(1)} m³，泥水沿侧沟东泄`, geom.intake.x, geom.intake.y);
  }
  if (!run.flags.sideExit && run.ledger.sideWaterOut > 1) {
    run.flags.sideExit = true;
    emit(run, "sideExit", `${run.preset.short} 工况：侧沟出流`, `分流物质沿侧沟到达东边界出口`, geom.sidePath[geom.sidePath.length - 1]?.x ?? 120, geom.sideExitY);
  }
  if (!run.flags.mainExit && run.ledger.mainWaterOut > 1) {
    run.flags.mainExit = true;
    emit(run, "mainExit", `${run.preset.short} 工况：主沟出流`, `水流经沟口沿主沟下游流出`, geom.mouthX, H - 1);
  }
  if (run.flags.awaitInterventionRestart && run.gate.throughFlux > 0.25) {
    run.flags.awaitInterventionRestart = false;
    run.flags.interventionRestart = true;
    emit(run, "restart", `${run.preset.short} 工况：移石后缺口过流，流团再起动`, "缺口恢复过流，剩余泥水与碎石改从沟口通过；原位沉积粗粒未移动", geom.mouthX, geom.mouthY);
  }
}

// ---------- 主推进 ----------
export function stepRun(run: DfRun, geom: Geometry, dt: number = SIM_DT): DfEvent[] {
  const before = run.events.length;
  run.time += dt;

  // 屈服判定：驱动应力 vs 随孔压调整衰减的屈服应力
  if (!run.started) {
    const resistance = run.yieldStress * (0.08 + 0.92 * Math.exp(-run.time / run.yieldTimeConst));
    if (run.drivingStress >= resistance) {
      run.started = true;
      run.startupT = run.time;
      for (const p of run.particles) {
        if (p.state === "queued") {
          p.state = "moving";
          p.vy = 0.5 + nextRand(run) * 0.5;
          p.vx = (nextRand(run) - 0.5) * 0.4;
        }
      }
      emit(
        run,
        "startup",
        `${run.preset.short} 工况：达到屈服条件，流团起动`,
        `初始体积含沙量 Cv=${(run.cvInitial * 100).toFixed(0)}%，屈服应力 ${(run.yieldStress / 1000).toFixed(1)} kPa；驱动应力 ${(run.drivingStress / 1000).toFixed(1)} kPa 满足起动条件，颗粒骨架失稳`,
        geom.sourceCenter.x,
        geom.sourceCenter.y,
      );
    }
  }

  routeWater(run, geom, dt);
  routeSideOverflow(run, geom, dt);
  updateFlowField(run, geom);
  settleFine(run, geom, dt);
  stepParticles(run, geom, dt);
  detectEvents(run, geom);

  return run.events.slice(before);
}
