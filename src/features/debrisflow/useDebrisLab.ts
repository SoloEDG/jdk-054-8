import { useCallback, useEffect, useRef, useState } from "react";
import { buildGeometry, type Geometry } from "./model/geometry";
import {
  applyRemoval,
  cloneSnapshot,
  createRun,
  stepRun,
  SIM_DT,
} from "./model/engine";
import { pickParticle } from "./ui/drawDebris";
import type {
  DfConfig,
  DfRun,
  PairedFrame,
  RunKey,
} from "./model/types";

export const DEFAULT_DF_CONFIG: DfConfig = {
  seed: 20261204,
  gravelCount: 200,
  gravelMaxD: 1.6,
  slurryVolume: 460,
  mouthWidth: 5.0,
};

const MAX_FRAMES = 800;

function makeFrame(seq: number, kind: PairedFrame["kind"], a: DfRun, b: DfRun): PairedFrame {
  return {
    index: seq,
    t: a.time,
    kind,
    a: cloneSnapshot(a),
    b: cloneSnapshot(b),
  };
}

export function useDebrisLab() {
  const [config, setConfig] = useState<DfConfig>(DEFAULT_DF_CONFIG);
  const [geom, setGeom] = useState<Geometry>(() => buildGeometry(DEFAULT_DF_CONFIG));
  const geomRef = useRef<Geometry>(geom);
  const liveRef = useRef<Record<RunKey, DfRun>>({
    A: createRun("A", DEFAULT_DF_CONFIG, geom),
    B: createRun("B", DEFAULT_DF_CONFIG, geom),
  });

  const initialFrame = useRef<PairedFrame>(makeFrame(0, "init", liveRef.current.A, liveRef.current.B));
  const framesRef = useRef<PairedFrame[]>([initialFrame.current]);
  const seqRef = useRef(1);
  const [frames, setFrames] = useState<PairedFrame[]>(framesRef.current);
  const [cursor, setCursor] = useState(0);
  const [running, setRunning] = useState(true);
  const [speed, setSpeed] = useState(2);
  const [autoPause, setAutoPause] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [checkpoint, setCheckpoint] = useState<string | null>(null);

  const autoPauseRef = useRef(autoPause);
  autoPauseRef.current = autoPause;

  const commitFrames = useCallback(() => {
    setFrames([...framesRef.current]);
    setCursor(framesRef.current.length - 1);
  }, []);

  const pushFrame = useCallback(
    (kind: PairedFrame["kind"]) => {
      const frame = makeFrame(seqRef.current++, kind, liveRef.current.A, liveRef.current.B);
      framesRef.current.push(frame);
      if (framesRef.current.length > MAX_FRAMES) {
        framesRef.current.splice(0, framesRef.current.length - MAX_FRAMES);
      }
      commitFrames();
      return frame;
    },
    [commitFrames],
  );

  const stepOnce = useCallback(() => {
    const evA = stepRun(liveRef.current.A, geomRef.current, SIM_DT);
    const evB = stepRun(liveRef.current.B, geomRef.current, SIM_DT);
    const hitDiversion =
      autoPauseRef.current && evB.some((e) => e.type === "diversion");
    pushFrame("tick");
    if (hitDiversion) {
      setRunning(false);
      const msg =
        "B 高固相工况已完成「堵口 → 渗流 → 侧沟分流」并自动暂停。点击 B 图中带琥珀色环的关键堵口石，或点击上方「移开 B 关键堵口石」按钮，再继续演化。";
      setCheckpoint(msg);
      setNotice(msg);
    }
    void evA;
  }, [pushFrame]);

  useEffect(() => {
    if (!running) return;
    const delay = Math.max(40, Math.round(130 / speed));
    const id = window.setInterval(stepOnce, delay);
    return () => window.clearInterval(id);
  }, [running, speed, stepOnce]);

  const toggleRun = useCallback(() => {
    setRunning((wasRunning) => {
      if (!wasRunning) setCursor(framesRef.current.length - 1);
      return !wasRunning;
    });
  }, []);

  const seek = useCallback((index: number) => {
    setRunning(false);
    const last = framesRef.current.length - 1;
    setCursor(Math.max(0, Math.min(last, index)));
  }, []);

  const seekTime = useCallback((time: number) => {
    const list = framesRef.current;
    let best = 0;
    let bestD = Infinity;
    list.forEach((f, i) => {
      const d = Math.abs(f.t - time);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    setRunning(false);
    setCursor(best);
  }, []);

  const goLive = useCallback(() => {
    setCursor(framesRef.current.length - 1);
  }, []);

  const applyConfig = useCallback(
    (next: DfConfig) => {
      const nextGeom = buildGeometry(next);
      geomRef.current = nextGeom;
      setGeom(nextGeom);
      const a = createRun("A", next, nextGeom);
      const b = createRun("B", next, nextGeom);
      liveRef.current = { A: a, B: b };
      const f0 = makeFrame(0, "init", a, b);
      framesRef.current = [f0];
      seqRef.current = 1;
      setFrames([f0]);
      setCursor(0);
      setConfig(next);
      setNotice(null);
      setCheckpoint(null);
      setRunning(true);
    },
    [],
  );

  const reset = useCallback(() => {
    applyConfig(config);
  }, [applyConfig, config]);

  const doRemove = useCallback(
    (runKey: RunKey, id: number) => {
      const run = liveRef.current[runKey];
      const particle = run.particles.find((p) => p.id === id);
      const ok = applyRemoval(run, geomRef.current, id);
      if (!ok) return false;
      pushFrame("intervention");
      setCheckpoint(null);
      setNotice(
        `已移开 ${runKey} 工况堵口物 #${id}（粒径 ${particle?.d.toFixed(2) ?? "?"} m，质量 ${particle?.mass.toFixed(1) ?? "?"} t）。其余已沉积粗粒保留当前位置；继续演化后，剩余水沙将从缺口改道。`,
      );
      return true;
    },
    [pushFrame],
  );

  const removeAt = useCallback(
    (runKey: RunKey, wx: number, wy: number): boolean => {
      if (running) return false;
      if (cursor !== framesRef.current.length - 1) {
        setNotice("历史回放帧为只读：请把回放条拖到最右端（最新时刻）后再移石。");
        return false;
      }
      const run = liveRef.current[runKey];
      const snap = cloneSnapshot(run);
      const id = pickParticle(snap, wx, wy);
      if (id == null) {
        setNotice("未点中碎石：请点击沟口处带琥珀色环的堵口石（或任意可动碎石）。");
        return false;
      }
      return doRemove(runKey, id);
    },
    [running, cursor, doRemove],
  );

  const removeKey = useCallback(
    (runKey: RunKey = "B") => {
      if (running) {
        setNotice("请先暂停演化，再移开堵口物。");
        return;
      }
      setCursor(framesRef.current.length - 1);
      const run = liveRef.current[runKey];
      let id: number | null = run.gate.keyId;
      if (id == null) {
        const lodged = run.particles
          .filter((p) => p.state === "lodged")
          .sort((p, q) => q.d - p.d);
        id = lodged[0]?.id ?? null;
      }
      if (id == null) {
        setNotice(`${runKey} 工况当前还没有堵口石：请先运行到「沟口堵口形成」之后再操作。`);
        return;
      }
      doRemove(runKey, id);
    },
    [running, doRemove],
  );

  const clearNotice = useCallback(() => setNotice(null), []);

  const frame = frames[Math.min(cursor, frames.length - 1)] ?? frames[0];
  const canInteract = !running && cursor === frames.length - 1;

  return {
    config,
    geom,
    frames,
    cursor,
    frame,
    running,
    speed,
    autoPause,
    notice,
    checkpoint,
    canInteract,
    setSpeed,
    setAutoPause,
    toggleRun,
    stepOnce,
    seek,
    seekTime,
    goLive,
    applyConfig,
    reset,
    removeAt,
    removeKey,
    clearNotice,
  };
}

export type DebrisLabApi = ReturnType<typeof useDebrisLab>;
