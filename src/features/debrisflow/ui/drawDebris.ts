import { DF_H, DF_W, type DfSnapshot, type RunKey } from "../model/types";
import type { Geometry as Geo } from "../model/geometry";

export const PX = 8; // 每世界单位（1 m）对应的画布像素

const BASE_CACHE = new WeakMap<Geo, HTMLCanvasElement>();

function rockColor(tone: number, key: boolean, lodged: boolean) {
  const hue = 26 + tone * 12;
  const sat = 10 + tone * 10;
  const light = 30 + tone * 16 + (key ? 6 : 0) - (lodged ? 4 : 0);
  return `hsl(${hue}, ${sat}%, ${light}%)`;
}

function buildBase(geom: Geo): HTMLCanvasElement {
  const cached = BASE_CACHE.get(geom);
  if (cached) return cached;
  const canvas = document.createElement("canvas");
  canvas.width = DF_W * PX;
  canvas.height = DF_H * PX;
  const ctx = canvas.getContext("2d")!;
  const { z, W, H, mouthX, mouthY, mouthHalf, sidePath } = geom;

  for (let iy = 0; iy < H; iy++) {
    for (let ix = 0; ix < W; ix++) {
      const i = iy * W + ix;
      const x = ix + 0.5;
      const y = iy + 0.5;
      const zc = z[i];
      const ze = z[iy * W + Math.min(W - 1, ix + 1)];
      const zs = z[Math.min(H - 1, iy + 1) * W + ix];
      const shade = Math.max(0.72, Math.min(1.22, 1 + (zc - ze) * 0.55 + (zc - zs) * 0.4));
      const h = Math.max(0, Math.min(1, (zc - 1.5) / 7));
      // 山地土色 -> 沟谷砾石浅色
      let r = 122 + h * 46;
      let g = 112 + h * 40;
      let b = 84 + h * 34;
      // 主沟槽内偏砾石色
      const cx = geom.cx(y);
      const half = geom.mainHalf(y, mouthHalf);
      const inChannel = Math.abs(x - cx) < half * 0.95;
      if (inChannel) {
        r = 178 + h * 18;
        g = 166 + h * 16;
        b = 138 + h * 14;
      }
      // 侧沟槽
      if (geom.sideMask[i]) {
        r = 168;
        g = 154;
        b = 122;
      }
      const noise = ((ix * 73856093) ^ (iy * 19349663)) % 100;
      const n = (noise / 100 - 0.5) * 10;
      ctx.fillStyle = `rgb(${Math.round((r + n) * shade)},${Math.round((g + n) * shade)},${Math.round((b + n) * shade)})`;
      ctx.fillRect(ix * PX, iy * PX, PX, PX);
    }
  }

  // 主沟中心线（淡虚线，引导视线）
  ctx.save();
  ctx.setLineDash([5, 7]);
  ctx.strokeStyle = "rgba(74,60,40,0.30)";
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  for (let y = 3; y <= H - 2; y += 1) {
    const x = geom.cx(y);
    if (y === 3) ctx.moveTo(x * PX, y * PX);
    else ctx.lineTo(x * PX, y * PX);
  }
  ctx.stroke();
  ctx.restore();

  // 侧沟中心线（青灰虚线）
  ctx.save();
  ctx.setLineDash([7, 6]);
  ctx.strokeStyle = "rgba(13,110,104,0.55)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  sidePath.forEach((p, idx) => {
    if (idx === 0) ctx.moveTo(p.x * PX, p.y * PX);
    else ctx.lineTo(p.x * PX, p.y * PX);
  });
  ctx.stroke();
  ctx.restore();

  // 沟口断面标记（仅地形口门，不预画堵口堆）
  const gx0 = (mouthX - mouthHalf) * PX;
  const gx1 = (mouthX + mouthHalf) * PX;
  const gy = mouthY * PX;
  ctx.save();
  ctx.strokeStyle = "rgba(58,46,32,0.75)";
  ctx.lineWidth = 2;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(gx0, gy);
  ctx.lineTo(gx1, gy);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(gx0, gy - 7);
  ctx.lineTo(gx0, gy + 7);
  ctx.moveTo(gx1, gy - 7);
  ctx.lineTo(gx1, gy + 7);
  ctx.stroke();
  ctx.fillStyle = "rgba(58,46,32,0.92)";
  ctx.font = "600 13px 'PingFang SC','Microsoft YaHei',sans-serif";
  ctx.textAlign = "center";
  const label = `狭窄沟口 ${geom.mouthWidth.toFixed(1)} m`;
  const ly = gy - 12;
  ctx.lineWidth = 4;
  ctx.strokeStyle = "rgba(244,241,232,0.9)";
  ctx.strokeText(label, mouthX * PX, ly);
  ctx.fillText(label, mouthX * PX, ly);
  ctx.restore();

  // 文字标注（带浅色描边 halo）
  const labelAt = (text: string, x: number, y: number, color = "rgba(48,40,28,0.92)", size = 13, rotate = 0) => {
    ctx.save();
    ctx.translate(x * PX, y * PX);
    ctx.rotate(rotate);
    ctx.font = `600 ${size}px 'PingFang SC','Microsoft YaHei',sans-serif`;
    ctx.textAlign = "center";
    ctx.lineWidth = 4;
    ctx.strokeStyle = "rgba(244,241,232,0.85)";
    ctx.strokeText(text, 0, 0);
    ctx.fillStyle = color;
    ctx.fillText(text, 0, 0);
    ctx.restore();
  };
  labelAt("物源区 · 流团", geom.sourceCenter.x, geom.sourceCenter.y - 10);
  labelAt("主沟下游", geom.cx(76), 77.5, "rgba(48,40,28,0.92)", 12);
  labelAt("主沟出口", geom.cx(82.5), 82.6, "rgba(30,70,96,0.95)", 12);
  // 侧沟标签沿中线方向
  const mid = sidePath[Math.floor(sidePath.length * 0.45)];
  const mid2 = sidePath[Math.floor(sidePath.length * 0.45) + 3];
  const ang = Math.atan2((mid2.y - mid.y) * PX, (mid2.x - mid.x) * PX);
  labelAt("侧沟", mid.x, mid.y - 1.2, "rgba(10,94,88,0.95)", 14, ang);
  const end = sidePath[sidePath.length - 1];
  labelAt("侧沟出口", Math.min(end.x - 6, DF_W - 12), end.y - 2.2, "rgba(10,94,88,0.95)", 12);

  // 比例尺（10 m = 10 格）
  ctx.save();
  ctx.strokeStyle = "rgba(40,34,24,0.8)";
  ctx.fillStyle = "rgba(40,34,24,0.85)";
  ctx.lineWidth = 3;
  const sx = 14;
  const sy = H * PX - 16;
  ctx.beginPath();
  ctx.moveTo(sx, sy);
  ctx.lineTo(sx + 10 * PX, sy);
  ctx.moveTo(sx, sy - 5);
  ctx.lineTo(sx, sy + 5);
  ctx.moveTo(sx + 10 * PX, sy - 5);
  ctx.lineTo(sx + 10 * PX, sy + 5);
  ctx.stroke();
  ctx.font = "11px 'IBM Plex Mono',monospace";
  ctx.textAlign = "left";
  ctx.fillText("0        10 m", sx, sy - 8);
  ctx.restore();

  BASE_CACHE.set(geom, canvas);
  return canvas;
}

export type RenderOptions = {
  interactive: boolean; // 暂停且位于最新时刻：可点选堵口石
  hoverId: number | null;
  runKey: RunKey;
};

export function renderDebris(
  canvas: HTMLCanvasElement,
  geom: Geo,
  snap: DfSnapshot,
  opts: RenderOptions,
) {
  const width = DF_W * PX;
  const height = DF_H * PX;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(buildBase(geom), 0, 0);

  const { w, f, fd } = snap;

  // 水 / 泥浆 / 沉积细料
  for (let iy = 0; iy < DF_H; iy++) {
    for (let ix = 0; ix < DF_W; ix++) {
      const i = iy * DF_W + ix;
      const depth = w[i];
      if (depth > 0.03) {
        const mud = Math.max(0, Math.min(0.88, (f[i] / (f[i] + depth + 0.01)) * 1.5));
        const r = Math.round(47 * (1 - mud) + 141 * mud);
        const g = Math.round(137 * (1 - mud) + 107 * mud);
        const b = Math.round(196 * (1 - mud) + 67 * mud);
        const alpha = Math.max(0.2, Math.min(0.9, 0.18 + depth * 0.6));
        ctx.fillStyle = `rgba(${r},${g},${b},${alpha})`;
        ctx.fillRect(ix * PX, iy * PX, PX, PX);
      }
      if (fd[i] > 0.02) {
        const a = Math.max(0.12, Math.min(0.8, fd[i] * 0.9));
        ctx.fillStyle = `rgba(169,130,79,${a})`;
        ctx.fillRect(ix * PX + 0.5, iy * PX + 0.5, PX - 1, PX - 1);
      }
    }
  }

  // 流速箭头（稀疏）
  ctx.save();
  ctx.strokeStyle = "rgba(235,246,255,0.5)";
  ctx.lineWidth = 1.4;
  for (let iy = 4; iy < DF_H - 2; iy += 7) {
    for (let ix = 4; ix < DF_W - 2; ix += 7) {
      const i = iy * DF_W + ix;
      const vx = snap.flowX[i];
      const vy = snap.flowY[i];
      const sp = Math.hypot(vx, vy);
      if (sp < 0.35) continue;
      const cxp = (ix + 0.5) * PX;
      const cyp = (iy + 0.5) * PX;
      const len = Math.min(11, 3 + sp * 4);
      const ux = vx / sp;
      const uy = vy / sp;
      const ex = cxp + ux * len;
      const ey = cyp + uy * len;
      ctx.beginPath();
      ctx.moveTo(cxp - ux * 3, cyp - uy * 3);
      ctx.lineTo(ex, ey);
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - ux * 4 - uy * 2.4, ey - uy * 4 + ux * 2.4);
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - ux * 4 + uy * 2.4, ey - uy * 4 - ux * 2.4);
      ctx.stroke();
    }
  }
  ctx.restore();

  // 堵口渗流：石堆处蓝色虚线渗流
  if (snap.gate.blocked && snap.gate.seepFlux > 0.01) {
    const gx = geom.mouthX * PX;
    const gy = geom.mouthY * PX;
    ctx.save();
    ctx.strokeStyle = "rgba(86,168,222,0.75)";
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 7]);
    ctx.lineDashOffset = -snap.time * 22;
    for (let k = 0; k < 3; k++) {
      const yy = gy - 6 - k * 7;
      ctx.beginPath();
      ctx.moveTo(gx - geom.mouthHalf * PX * 0.8, yy);
      ctx.quadraticCurveTo(gx, yy + 3, gx + geom.mouthHalf * PX * 0.8, yy);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 事件位置标记（只画当前帧事件表里已实测发生的事件）
  const lastOf = (type: string) => {
    for (let i = snap.events.length - 1; i >= 0; i--) if (snap.events[i].type === type) return snap.events[i];
    return null;
  };
  const blockedEv = lastOf("blocked");
  const divertEv = lastOf("diversion");
  const interveneEv = lastOf("intervene");
  if (blockedEv && snap.gate.blocked) {
    const bx = (blockedEv.x ?? geom.mouthX) * PX;
    const by = (blockedEv.y ?? geom.mouthY - 0.5) * PX;
    const pulse = 1 + Math.sin(snap.time * 4) * 0.12;
    ctx.save();
    ctx.strokeStyle = "rgba(245,158,11,0.9)";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(bx, by, 15 * pulse, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
  if (divertEv) {
    const dx = (divertEv.x ?? geom.intake.x) * PX;
    const dy = (divertEv.y ?? geom.intake.y) * PX;
    ctx.save();
    ctx.fillStyle = "rgba(13,148,136,0.95)";
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(dx, dy - 8);
    ctx.lineTo(dx + 8, dy);
    ctx.lineTo(dx, dy + 8);
    ctx.lineTo(dx - 8, dy);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  if (interveneEv) {
    const ix2 = (interveneEv.x ?? 0) * PX;
    const iy2 = (interveneEv.y ?? 0) * PX;
    ctx.save();
    ctx.strokeStyle = "rgba(220,68,40,0.95)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(ix2 - 7, iy2 - 7);
    ctx.lineTo(ix2 + 7, iy2 + 7);
    ctx.moveTo(ix2 + 7, iy2 - 7);
    ctx.lineTo(ix2 - 7, iy2 + 7);
    ctx.stroke();
    ctx.restore();
  }

  // 粗碎石粒子
  for (const p of snap.particles) {
    if (p.state === "removed" || p.state === "exited") continue;
    const cxp = p.x * PX;
    const cyp = p.y * PX;
    const radius = Math.max(1.8, p.r * PX);
    const isLodged = p.state === "lodged";
    ctx.beginPath();
    ctx.arc(cxp, cyp, radius, 0, Math.PI * 2);
    ctx.fillStyle = rockColor(p.tone, p.keyStone, isLodged || p.anchored);
    ctx.fill();
    ctx.lineWidth = p.keyStone ? 1.8 : 1;
    ctx.strokeStyle = p.keyStone ? "rgba(60,40,20,0.95)" : "rgba(38,30,22,0.8)";
    ctx.stroke();
    // 高光
    ctx.beginPath();
    ctx.arc(cxp - radius * 0.28, cyp - radius * 0.3, radius * 0.32, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255,250,240,0.28)";
    ctx.fill();

    // 关键堵口石 / 可点选提示环
    if (isLodged && (p.keyStone || snap.gate.keyId === p.id)) {
      const pulse = 1 + Math.sin(snap.time * 5) * 0.1;
      ctx.beginPath();
      ctx.arc(cxp, cyp, radius + 5 * pulse, 0, Math.PI * 2);
      ctx.strokeStyle = opts.interactive ? "rgba(245,158,11,0.95)" : "rgba(245,158,11,0.55)";
      ctx.lineWidth = opts.interactive ? 2.6 : 1.6;
      ctx.stroke();
    } else if (opts.interactive && isLodged) {
      ctx.beginPath();
      ctx.arc(cxp, cyp, radius + 3.5, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(245,158,11,0.6)";
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
    if (opts.hoverId === p.id) {
      ctx.beginPath();
      ctx.arc(cxp, cyp, radius + 3, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(255,255,255,0.95)";
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }
}

// 点选命中：返回世界坐标附近最近的可操作碎石 id
export function pickParticle(snap: DfSnapshot, wx: number, wy: number): number | null {
  let best: number | null = null;
  let bestD = Infinity;
  for (const p of snap.particles) {
    if (p.state === "removed" || p.state === "exited") continue;
    const d = Math.hypot(p.x - wx, p.y - wy);
    const threshold = Math.max(0.9, p.r + 0.75);
    if (d < threshold && d < bestD) {
      bestD = d;
      best = p.id;
    }
  }
  return best;
}
