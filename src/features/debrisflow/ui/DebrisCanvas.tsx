import { useEffect, useRef, useState } from "react";
import { DF_H, DF_W, type DfSnapshot, type RunKey } from "../model/types";
import type { Geometry } from "../model/geometry";
import { pickParticle, renderDebris } from "./drawDebris";

type Props = {
  geom: Geometry;
  snap: DfSnapshot;
  runKey: RunKey;
  interactive: boolean;
  onPick: (runKey: RunKey, wx: number, wy: number) => void;
};

export function DebrisCanvas({ geom, snap, runKey, interactive, onPick }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [hoverId, setHoverId] = useState<number | null>(null);
  const hoverRef = useRef<number | null>(null);

  useEffect(() => {
    if (ref.current) renderDebris(ref.current, geom, snap, { interactive, hoverId, runKey });
  }, [geom, snap, interactive, hoverId, runKey]);

  const toWorld = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return {
      x: ((event.clientX - box.left) / box.width) * DF_W,
      y: ((event.clientY - box.top) / box.height) * DF_H,
    };
  };

  return (
    <canvas
      ref={ref}
      className={`df-canvas${interactive ? " interactive" : ""}`}
      aria-label={`工况 ${runKey} 泥石流沙盘`}
      onPointerMove={(event) => {
        if (!interactive) return;
        const { x, y } = toWorld(event);
        const id = pickParticle(snap, x, y);
        if (id !== hoverRef.current) {
          hoverRef.current = id;
          setHoverId(id);
        }
        event.currentTarget.style.cursor = id != null ? "pointer" : "crosshair";
      }}
      onPointerLeave={() => {
        hoverRef.current = null;
        setHoverId(null);
      }}
      onPointerDown={(event) => {
        if (!interactive) return;
        const { x, y } = toWorld(event);
        onPick(runKey, x, y);
      }}
    />
  );
}
