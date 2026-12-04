import { DF_H, DF_W, type DfConfig } from "./types";

// 平滑插值
export function smoothstep(t: number) {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}
function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

// 确定性哈希噪声（地形微起伏）
export function hash2(ix: number, iy: number) {
  let h = (ix * 374761393 + iy * 668265263) | 0;
  h = (h ^ (h >> 13)) | 0;
  h = Math.imul(h, 1274126177);
  h = (h ^ (h >> 16)) >>> 0;
  return h / 4294967295;
}

export type Pt = { x: number; y: number };

export type Geometry = {
  W: number;
  H: number;
  mouthWidth: number;
  mouthY: number; // 沟口断面线 y（网格线，行 59/60 之间）
  mouthX: number; // 沟口中心 x
  mouthHalf: number; // 沟口半宽 m
  z: Float64Array;
  gateEdgeFlag: Uint8Array; // 以南边跨过沟口线的单元索引
  sideMask: Uint8Array; // 侧沟槽内单元
  sidePath: Pt[]; // 侧沟中心线采样点
  sideExitY: number;
  intake: Pt & { z: number };
  saddle: { crestZ: number; width: number; from: number[]; to: number[]; gauge: number[] };
  sourceCenter: Pt;
  cx: (y: number) => number;
  mainHalf: (y: number, mouthHalf?: number) => number;
};

// 主沟中心线（略有弯曲）
export function mainCx(y: number) {
  return 47 + 7.5 * Math.sin(y * 0.085 + 0.4);
}

// 主沟半宽沿程变化：物源盆地宽 -> 窄沟口 -> 下游展宽
export function mainHalfWidth(y: number, mouthHalf: number) {
  if (y <= 24) return 11.5;
  if (y <= 46) return lerp(11.5, 6.2, smoothstep((y - 24) / 22));
  if (y <= 60) return lerp(6.2, mouthHalf, smoothstep((y - 46) / 14));
  if (y <= 76) return lerp(mouthHalf, 7.2, smoothstep((y - 60) / 16));
  return 7.2;
}

// 区域基底高程：上游陡、下游缓，并在物源段加陡
function baseElev(y: number) {
  const regional = 9.6 - 0.05 * y;
  const upperSteepening = 1.7 * smoothstep((y - 8) / 26); // y≈8..34 额外降落
  return regional - upperSteepening;
}

// Catmull-Rom 采样侧沟中心线
function catmullRom(points: Pt[], samplesPerSeg = 10): Pt[] {
  const out: Pt[] = [];
  const p = [points[0], ...points, points[points.length - 1]];
  for (let i = 1; i < p.length - 2; i++) {
    const p0 = p[i - 1];
    const p1 = p[i];
    const p2 = p[i + 1];
    const p3 = p[i + 2];
    for (let s = 0; s < samplesPerSeg; s++) {
      const t = s / samplesPerSeg;
      const t2 = t * t;
      const t3 = t2 * t;
      out.push({
        x: 0.5 *
          (2 * p1.x +
            (-p0.x + p2.x) * t +
            (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
            (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
        y: 0.5 *
          (2 * p1.y +
            (-p0.y + p2.y) * t +
            (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
            (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
      });
    }
  }
  out.push(points[points.length - 1]);
  return out;
}

function distToPolyline(x: number, y: number, path: Pt[]) {
  let best = Infinity;
  let bestS = 0;
  let acc = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i];
    const b = path[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1e-6;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (len * len)));
    const px = a.x + dx * t;
    const py = a.y + dy * t;
    const d = Math.hypot(x - px, y - py);
    if (d < best) {
      best = d;
      bestS = acc + t * len;
    }
    acc += len;
  }
  return { d: best, s: bestS };
}

export function buildGeometry(cfg: DfConfig): Geometry {
  const W = DF_W;
  const H = DF_H;
  const mouthY = 60;
  const mouthHalf = cfg.mouthWidth / 2;
  const mouthX = mainCx(mouthY);
  const z = new Float64Array(W * H);

  // 侧沟：从沟口紧邻上游的东侧鞍部（漫溢槛）向东偏南延伸至东边界
  const intakeY = 54;
  const intakeX = mainCx(intakeY) + mainHalfWidth(intakeY, mouthHalf) * 0.92;
  const sideControl: Pt[] = [
    { x: intakeX, y: intakeY },
    { x: intakeX + 12, y: intakeY + 1.5 },
    { x: intakeX + 28, y: intakeY + 5 },
    { x: intakeX + 46, y: intakeY + 11 },
    { x: 112, y: 70.5 },
    { x: W + 1, y: 72 },
  ];
  const sidePath = catmullRom(sideControl, 9);
  // 鞍部槛顶高程：高于同处主沟深槽床面；稀性大脉冲可漫过，
  // 高固相 B 主要在沟口堵口、壅水后稳定漫溢侧沟
  const sillZ = baseElev(intakeY) + 0.5;
  const crestLen = 5; // 槛顶平段长度 m
  const sideSlope = 0.07;
  const sideHalf = 2.5;
  const sideBank = 2.0;

  const sideMask = new Uint8Array(W * H);
  const sideHeadCells: number[] = [];

  for (let iy = 0; iy < H; iy++) {
    for (let ix = 0; ix < W; ix++) {
      const x = ix + 0.5;
      const y = iy + 0.5;
      const cx = mainCx(y);
      const half = mainHalfWidth(y, mouthHalf);
      const dx = x - cx;
      // 主沟 V/U 形槽：中心线最低，向两岸抬升（深切槽形，约束流团在沟内）
      const cross = 3.4 * (1 - Math.exp(-Math.pow(dx / half, 2)));
      let elevation = baseElev(y) + cross;
      // 微地形起伏
      elevation += (hash2(ix, iy) - 0.5) * 0.14;

      // 侧沟槽：槛顶平段之后沿程下切
      const { d, s } = distToPolyline(x, y, sidePath);
      if (d < sideHalf + 2.2) {
        const bed = sillZ - sideSlope * Math.max(0, s - crestLen);
        const sideSurface = bed + sideBank * (1 - Math.exp(-Math.pow(d / sideHalf, 2)));
        if (sideSurface < elevation) elevation = sideSurface;
        if (d < sideHalf * 0.92) {
          sideMask[iy * W + ix] = 1;
          if (s > crestLen - 1.5 && s < crestLen + 3.5 && d < sideHalf * 0.8) sideHeadCells.push(iy * W + ix);
        }
      }
      z[iy * W + ix] = elevation;
    }
  }

  // 沟口断面过流边标记：第 59 行单元的南边（y=60 网格线），x 落在口门范围
  const gateEdgeFlag = new Uint8Array(W * H);
  const gyRow = Math.round(mouthY) - 1; // 59
  for (let ix = 0; ix < W; ix++) {
    const edgeX = ix + 0.5;
    if (Math.abs(edgeX - mouthX) <= mouthHalf + 1.6) {
      gateEdgeFlag[gyRow * W + ix] = 1;
    }
  }

  // 鞍部溢流：主沟深槽池区单元（床面不高于槛顶，作为水位 gauge 与供水区）
  const saddleFrom: number[] = [];
  const gaugeCandidates: number[] = [];
  let gaugeMinZ = Infinity;
  for (let iy = intakeY - 5; iy <= intakeY + 4; iy++) {
    if (iy < 0 || iy >= H) continue;
    for (let ix = 0; ix < W; ix++) {
      const x = ix + 0.5;
      const y = iy + 0.5;
      const i = iy * W + ix;
      if (sideMask[i]) continue;
      const inCore = Math.abs(x - mainCx(y)) <= mainHalfWidth(y, mouthHalf) * 0.7;
      if (inCore && z[i] <= sillZ + 0.1) saddleFrom.push(i);
      if (Math.abs(x - mainCx(y)) <= mainHalfWidth(y, mouthHalf) * 0.45) {
        gaugeCandidates.push(i);
        gaugeMinZ = Math.min(gaugeMinZ, z[i]);
      }
    }
  }
  const saddleGauge = gaugeCandidates.filter((i) => z[i] <= gaugeMinZ + 0.35);
  const saddleTo = sideHeadCells.length > 0 ? sideHeadCells : sideMask ? (() => {
    const arr: number[] = [];
    for (let i = 0; i < sideMask.length; i++) if (sideMask[i]) arr.push(i);
    return arr.slice(0, 24);
  })() : [];

  return {
    W,
    H,
    mouthWidth: cfg.mouthWidth,
    mouthY,
    mouthX,
    mouthHalf,
    z,
    gateEdgeFlag,
    sideMask,
    sidePath,
    sideExitY: 72,
    intake: { x: intakeX, y: intakeY, z: sillZ },
    saddle: { crestZ: sillZ, width: sideHalf * 2, from: saddleFrom, to: saddleTo, gauge: saddleGauge },
    sourceCenter: { x: mainCx(17), y: 17 },
    cx: (y: number) => mainCx(y),
    mainHalf: (y: number) => mainHalfWidth(y, mouthHalf),
  };
}

// 判断边界出流归属
export function boundaryKind(geom: Geometry, ix: number, iy: number): "main" | "side" | "other" {
  if (iy >= geom.H - 1) return "main";
  if (ix >= geom.W - 1) {
    const y = iy + 0.5;
    if (Math.abs(y - geom.sideExitY) <= 6) return "side";
    return "other";
  }
  return "other";
}
