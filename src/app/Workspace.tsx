import { useState } from "react";
import { ErosionWorkspace } from "./ErosionWorkspace";
import { DebrisFlowLab } from "../features/debrisflow/DebrisFlowLab";

type View = "debris" | "erosion";

export function Workspace() {
  const [view, setView] = useState<View>("debris");
  return (
    <div className="app-root">
      <nav className="app-switch" aria-label="实验视图切换">
        <button
          type="button"
          aria-pressed={view === "debris"}
          className={view === "debris" ? "active" : ""}
          onClick={() => setView("debris")}
        >
          高含沙泥石流对照
        </button>
        <button
          type="button"
          aria-pressed={view === "erosion"}
          className={view === "erosion" ? "active" : ""}
          onClick={() => setView("erosion")}
        >
          地貌侵蚀沙盘
        </button>
      </nav>
      {view === "debris" ? <DebrisFlowLab /> : <ErosionWorkspace />}
    </div>
  );
}
