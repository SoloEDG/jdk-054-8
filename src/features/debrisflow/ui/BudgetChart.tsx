import { useEffect, useMemo, useRef } from "react";
import type { PairedFrame } from "../model/types";
import { snapshotBudget } from "../model/engine";

const W = 760;
const H = 168;
const PAD_L = 44;
const PAD_R = 12;
const PAD_T = 12;
const PAD_B = 22;

type Series = {
  t: number[];
  aWater: number[];
  bWater: number[];
  aSolid: number[];
  bSolid: number[];
  aOut: number[];
  bOut: number[];
  maxT: number;
  maxM: number;
};

function buildSeries(frames: PairedFrame[]): Series {
  const t: number[] = [];
  const aWater: number[] = [];
  const bWater: number[] = [];
  const aSolid: number[] = [];
  const bSolid: number[] = [];
  const aOut: number[] = [];
  const bOut: number[] = [];
  let maxM = 1;
  for (const f of frames) {
    const ba = snapshotBudget(f.a);
    const bb = snapshotBudget(f.b);
    t.push(f.t);
    aWater.push(ba.waterStored);
    bWater.push(bb.waterStored);
    aSolid.push(ba.solidStored);
    bSolid.push(bb.solidStored);
    aOut.push(f.a.ledger.outWater + f.a.ledger.outFine + f.a.ledger.outCoarse);
    bOut.push(f.b.ledger.outWater + f.b.ledger.outFine + f.b.ledger.outCoarse);
    maxM = Math.max(maxM, f.a.totalMass, f.b.totalMass);
  }
  return { t, aWater, bWater, aSolid, bSolid, aOut, bOut, maxT: t[t.length - 1] ?? 1, maxM };
}

export function BudgetChart({ frames, cursor }: { frames: PairedFrame[]; cursor: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const series = useMemo(() => buildSeries(frames), [frames]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d")!;
    ctx.clearRect(0, 0, W, H);
    const plotW = W - PAD_L - PAD_R;
    const plotH = H - PAD_T - PAD_B;
    const xOf = (tv: number) => PAD_L + (tv / Math.max(1, series.maxT)) * plotW;
    const yOf = (mv: number) => PAD_T + plotH - (mv / series.maxM) * plotH;

    // 网格与坐标
    ctx.strokeStyle = "rgba(90,100,88,0.18)";
    ctx.fillStyle = "rgba(70,82,72,0.85)";
    ctx.font = "10px 'IBM Plex Mono',monospace";
    ctx.lineWidth = 1;
    for (let g = 0; g <= 4; g++) {
      const mv = (series.maxM * g) / 4;
      const y = yOf(mv);
      ctx.beginPath();
      ctx.moveTo(PAD_L, y);
      ctx.lineTo(W - PAD_R, y);
      ctx.stroke();
      ctx.textAlign = "right";
      ctx.fillText(mv.toFixed(0), PAD_L - 6, y + 3);
    }
    ctx.textAlign = "center";
    for (let g = 0; g <= 4; g++) {
      const tv = (series.maxT * g) / 4;
      const x = xOf(tv);
      ctx.fillText(`${tv.toFixed(0)}s`, x, H - 7);
    }

    const drawLine = (values: number[], color: string, width: number, dash: number[] = []) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      values.forEach((v, i) => {
        const x = xOf(series.t[i]);
        const y = yOf(v);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();
    };

    // 累计流出（点线）
    drawLine(series.aOut, "rgba(43,127,184,0.55)", 1.4, [2, 4]);
    drawLine(series.bOut, "rgba(194,97,31,0.55)", 1.4, [2, 4]);
    // 固体储存（虚线）
    drawLine(series.aSolid, "#5b93bd", 1.8, [6, 3]);
    drawLine(series.bSolid, "#d08a4e", 1.8, [6, 3]);
    // 水储存（实线）
    drawLine(series.aWater, "#2b7fb8", 2.2);
    drawLine(series.bWater, "#c2611f", 2.2);

    // 当前回放游标
    const cf = frames[Math.min(cursor, frames.length - 1)];
    if (cf) {
      const x = xOf(cf.t);
      ctx.strokeStyle = "rgba(40,50,42,0.55)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x, PAD_T);
      ctx.lineTo(x, PAD_T + plotH);
      ctx.stroke();
    }
  }, [series, cursor, frames]);

  return (
    <div className="df-chart-wrap">
      <canvas ref={ref} className="df-chart" aria-label="固液储存与流出过程曲线" />
      <div className="df-chart-legend">
        <span><i style={{ background: "#2b7fb8" }} />A 存水</span>
        <span><i style={{ background: "#c2611f" }} />B 存水</span>
        <span><i className="dash" style={{ background: "#5b93bd" }} />A 存固</span>
        <span><i className="dash" style={{ background: "#d08a4e" }} />B 存固</span>
        <span><i className="dot" />累计流出</span>
        <span className="df-chart-unit">单位 t（水按 1 t/m³）</span>
      </div>
    </div>
  );
}
