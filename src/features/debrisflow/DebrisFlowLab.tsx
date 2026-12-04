import { useMemo, useState } from "react";
import {
  MILESTONES,
  PRESETS,
  type DfConfig,
  type DfEvent,
  type DfSnapshot,
  type RunKey,
} from "./model/types";
import { snapshotBudget } from "./model/engine";
import { useDebrisLab, DEFAULT_DF_CONFIG } from "./useDebrisLab";
import { DebrisCanvas } from "./ui/DebrisCanvas";
import { BudgetChart } from "./ui/BudgetChart";
import "./debris.css";

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  unit,
  onChange,
  format,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  onChange: (v: number) => void;
  format?: (v: number) => string;
}) {
  return (
    <label className="df-slider">
      <span className="df-slider-head">
        <span>{label}</span>
        <output>
          {format ? format(value) : value} {unit}
        </output>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

function StatusChips({ snap }: { snap: DfSnapshot }) {
  const chips: { text: string; cls: string }[] = [];
  if (snap.started) chips.push({ text: `屈服起动 ${(snap.startupT ?? 0).toFixed(0)}s`, cls: "chip-start" });
  if (snap.gate.blocked) chips.push({ text: `沟口堵口 · ${snap.gate.lodgedIds.length} 块`, cls: "chip-block" });
  if (snap.flags.seepage) chips.push({ text: "石堆渗流", cls: "chip-seep" });
  if (snap.flags.diversion) chips.push({ text: "侧沟分流", cls: "chip-side" });
  if (snap.events.some((e) => e.type === "intervene")) chips.push({ text: "人工移石", cls: "chip-intervene" });
  if (snap.flags.interventionRestart || snap.events.some((e) => e.type === "restart"))
    chips.push({ text: "再起动", cls: "chip-restart" });
  return (
    <span className="df-chips">
      {chips.length === 0 && <span className="df-chip chip-idle">待起动</span>}
      {chips.map((c) => (
        <span key={c.text} className={`df-chip ${c.cls}`}>
          {c.text}
        </span>
      ))}
    </span>
  );
}

function MilestoneTable({ frame, onSeek }: { frame: { a: DfSnapshot; b: DfSnapshot }; onSeek: (t: number) => void }) {
  const firstAt = (snap: DfSnapshot, type: DfEvent["type"]) =>
    snap.events.find((e) => e.type === type);
  return (
    <table className="df-milestone">
      <thead>
        <tr>
          <th>关键时刻</th>
          <th className="col-a">A 低固相</th>
          <th className="col-b">B 高固相</th>
        </tr>
      </thead>
      <tbody>
        {MILESTONES.map((m) => {
          const ea = firstAt(frame.a, m.type);
          const eb = firstAt(frame.b, m.type);
          return (
            <tr key={m.type} title={m.hint}>
              <th scope="row">{m.label}</th>
              <td className="col-a">
                {ea ? (
                  <button className="df-time-btn time-a" onClick={() => onSeek(ea.t)}>
                    {ea.t.toFixed(1)} s
                  </button>
                ) : (
                  <span className="df-na">未发生</span>
                )}
              </td>
              <td className="col-b">
                {eb ? (
                  <button className="df-time-btn time-b" onClick={() => onSeek(eb.t)}>
                    {eb.t.toFixed(1)} s
                  </button>
                ) : (
                  <span className="df-na">未发生</span>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function EventLog({ frame, onSeek }: { frame: { a: DfSnapshot; b: DfSnapshot }; onSeek: (t: number) => void }) {
  const events = useMemo(() => {
    const all = [
      ...frame.a.events.map((e) => ({ ...e, run: "A" as RunKey })),
      ...frame.b.events.map((e) => ({ ...e, run: "B" as RunKey })),
    ];
    return all.sort((x, y) => y.t - x.t || y.id - x.id).slice(0, 26);
  }, [frame]);
  return (
    <ol className="df-log">
      {events.length === 0 && <li className="df-log-empty">尚无事件，点击运行开始。</li>}
      {events.map((e) => (
        <li key={`${e.run}-${e.id}`}>
          <button className="df-log-item" onClick={() => onSeek(e.t)}>
            <span className={`df-log-run run-${e.run.toLowerCase()}`}>{e.run}</span>
            <span className="df-log-body">
              <strong>
                <span className="df-log-t">{e.t.toFixed(1)} s</span>
                {e.label.replace(/^[AB] 工况：/, "")}
              </strong>
              {e.detail && <em>{e.detail}</em>}
            </span>
          </button>
        </li>
      ))}
    </ol>
  );
}

function BudgetReadout({ snap }: { snap: DfSnapshot }) {
  const b = snapshotBudget(snap);
  const l = snap.ledger;
  const rows: [string, string][] = [
    ["总质量（两工况相同）", `${snap.totalMass.toFixed(0)} t`],
    ["储存水（液相）", `${b.waterStored.toFixed(1)} t`],
    ["储存细料", `${b.fineStored.toFixed(1)} t`],
    ["储存粗碎石", `${b.coarseStored.toFixed(1)} t`],
    ["累计流出 · 水", `${l.outWater.toFixed(1)} t`],
    ["累计流出 · 细料", `${l.outFine.toFixed(1)} t`],
    ["累计流出 · 粗粒", `${l.outCoarse.toFixed(1)} t`],
    ["侧沟流出 · 水/粗", `${l.sideWaterOut.toFixed(1)} / ${l.sideCoarseOut.toFixed(1)} t`],
    ["人工移走堵口石", `${l.removedCoarse.toFixed(1)} t`],
    ["守恒残差", `${b.residual.toExponential(1)} t`],
  ];
  return (
    <dl className="df-budget">
      {rows.map(([k, v]) => (
        <div key={k} className={k.includes("残差") ? "df-residual" : ""}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const MECHANICS = [
  {
    title: "屈服才起动",
    body: "高固相 B 初始体积含沙量约 47%，屈服应力随含沙量与颗粒接触急增；驱动应力不足时流团整体静止，约 10 s 孔压调整后才满足屈服条件起动。低固相 A 几乎即刻起动。",
  },
  {
    title: "颗粒支撑 · 窄口架堵",
    body: "高固相中碎石互相接触、形成力链；最大块石在 5 m 狭窄沟口架桥，后续粗粒滞留成堵口堆。琥珀色环标出可移开的关键石，堵口位置由模拟自然产生，不预先绘制。",
  },
  {
    title: "水渗过石堆",
    body: "堵口形成后表层流被石堆阻滞，水沿粗粒孔隙渗过（沟口蓝色虚线），渗流量逐帧计入液相账本；上游水位继续壅高。",
  },
  {
    title: "粗细分选 · 侧沟漫流",
    body: "低固相时细料随水先行、粗粒滞后并沿途沉积，前后缘间距持续拉大；B 堵口壅水漫过侧沟鞍部槛，分流沿侧沟向东出口下泄，事件时刻由实测触发。",
  },
  {
    title: "暂停移石 · 路径改变",
    body: "暂停后点击堵口石（或按钮）移走一块：拱支撑破坏、形成持久缺口，其余已沉积粗粒保留当前位置，剩余固液改从主沟通过。回放帧可逐时刻核对储存、流出与再起动。",
  },
];

export function DebrisFlowLab() {
  const lab = useDebrisLab();
  const [draft, setDraft] = useState<DfConfig>(DEFAULT_DF_CONFIG);
  const { frame } = lab;

  const lastFrame = lab.frames[lab.frames.length - 1];
  const blockIdx = useMemo(
    () => lab.frames.findIndex((f) => f.b.events.some((e) => e.type === "blocked")),
    [lab.frames],
  );
  const divertIdx = useMemo(
    () => lab.frames.findIndex((f) => f.b.events.some((e) => e.type === "diversion")),
    [lab.frames],
  );
  const maxT = Math.max(1, lastFrame?.t ?? 1);
  const tickEvents = useMemo(
    () => [
      ...(lastFrame?.a.events ?? []).map((e) => ({ ...e, run: "A" as RunKey })),
      ...(lastFrame?.b.events ?? []).map((e) => ({ ...e, run: "B" as RunKey })),
    ],
    [lastFrame],
  );

  const update = (patch: Partial<DfConfig>) => setDraft((d) => ({ ...d, ...patch }));

  return (
    <div className="df-app">
      <header className="df-header">
        <div className="df-title">
          <span className="df-eyebrow">DEBRIS FLOW LAB · 山沟高含沙泥石流对照</span>
          <h1>
            流团堵口与侧沟漫流 <span>同样总质量 · 两种含水比例 · 可干预回放</span>
          </h1>
        </div>
        <div className="df-header-controls">
          <div className="df-segmented" role="group" aria-label="播放速度">
            {[1, 2, 4].map((s) => (
              <button
                key={s}
                aria-pressed={lab.speed === s}
                onClick={() => lab.setSpeed(s)}
              >
                {s}×
              </button>
            ))}
          </div>
          <button onClick={lab.reset} title="用当前参数重新生成两组对照">
            重置实验
          </button>
          <button onClick={lab.stepOnce} disabled={lab.running}>
            单步
          </button>
          <button className="df-primary" onClick={lab.toggleRun}>
            {lab.running ? "⏸ 暂停" : "▶ 运行"}
          </button>
        </div>
      </header>

      <main className="df-layout">
        <aside className="df-left">
          <section className="df-card">
            <h2>
              试验配料 <span>A/B 共享</span>
            </h2>
            <SliderRow
              label="可动碎石数量"
              value={draft.gravelCount}
              min={60}
              max={420}
              step={10}
              unit="块"
              onChange={(v) => update({ gravelCount: v })}
            />
            <SliderRow
              label="碎石最大粒径"
              value={draft.gravelMaxD}
              min={0.8}
              max={2.6}
              step={0.1}
              unit="m"
              format={(v) => v.toFixed(1)}
              onChange={(v) => update({ gravelMaxD: v })}
            />
            <SliderRow
              label="泥水体积"
              value={draft.slurryVolume}
              min={180}
              max={900}
              step={10}
              unit="m³"
              onChange={(v) => update({ slurryVolume: v })}
            />
            <SliderRow
              label="狭窄沟口净宽"
              value={draft.mouthWidth}
              min={2.6}
              max={8}
              step={0.2}
              unit="m"
              format={(v) => v.toFixed(1)}
              onChange={(v) => update({ mouthWidth: v })}
            />
            <div className="df-seed-row">
              <span className="mono">碎石种子 #{draft.seed}</span>
              <button
                className="df-ghost"
                onClick={() => update({ seed: (Math.floor(Math.random() * 1e9) >>> 0) })}
              >
                换一组碎石
              </button>
            </div>
            <button className="df-primary df-full" onClick={() => lab.applyConfig(draft)}>
              应用参数 · 重建 A/B 对照
            </button>
            <label className="df-check">
              <input
                type="checkbox"
                checked={lab.autoPause}
                onChange={(e) => lab.setAutoPause(e.target.checked)}
              />
              到达 B「侧沟分流」时自动暂停，方便移石
            </label>
          </section>

          <section className="df-card">
            <h2>配料对照（同一总质量）</h2>
            <table className="df-composition">
              <thead>
                <tr>
                  <th />
                  <th className="col-a">A 低固相</th>
                  <th className="col-b">B 高固相</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th>含水质量比</th>
                  <td className="col-a">{Math.round(PRESETS.A.waterShare * 100)}%</td>
                  <td className="col-b">{Math.round(PRESETS.B.waterShare * 100)}%</td>
                </tr>
                <tr>
                  <th>总质量</th>
                  <td>{frame.a.totalMass.toFixed(0)} t</td>
                  <td>{frame.b.totalMass.toFixed(0)} t</td>
                </tr>
                <tr>
                  <th>水</th>
                  <td>{frame.a.massWater.toFixed(0)} t</td>
                  <td>{frame.b.massWater.toFixed(0)} t</td>
                </tr>
                <tr>
                  <th>细料（泥砂）</th>
                  <td>{frame.a.massFine.toFixed(0)} t</td>
                  <td>{frame.b.massFine.toFixed(0)} t</td>
                </tr>
                <tr>
                  <th>可动粗碎石</th>
                  <td>{frame.a.massCoarse.toFixed(0)} t</td>
                  <td>{frame.b.massCoarse.toFixed(0)} t</td>
                </tr>
                <tr>
                  <th>初始体积含沙量</th>
                  <td>{(frame.a.cvInitial * 100).toFixed(0)}%</td>
                  <td>{(frame.b.cvInitial * 100).toFixed(0)}%</td>
                </tr>
              </tbody>
            </table>
            <p className="df-note">
              两组使用同一随机种子生成完全相同的碎石级配与位置；仅水/细料配比不同，总质量一致。
            </p>
          </section>

          <section className="df-card df-howto">
            <h2>观察路径</h2>
            <ol>
              <li>运行对照，先看 A 的细料随水超前、B 的屈服等待与整体起动。</li>
              <li>观察 B 粗粒在窄口架桥堵口、水从石堆渗过。</li>
              <li>堵口壅水漫入侧沟后自动暂停（可关闭）。</li>
              <li>点击琥珀色关键堵口石，或用「移开 B 关键石」。</li>
              <li>继续演化，并用回放条 / 曲线 / 账本核对固液去向。</li>
            </ol>
          </section>
        </aside>

        <section className="df-center">
          <div className="df-stagebar">
            <span className="df-clock">
              模拟时刻 <strong>{frame.t.toFixed(1)} s</strong>
              {lab.cursor !== lab.frames.length - 1 && <em>（回放帧 {lab.cursor + 1}/{lab.frames.length}）</em>}
            </span>
            <div className="df-stage-actions">
              <button disabled={blockIdx < 0} onClick={() => blockIdx >= 0 && lab.seek(blockIdx)}>
                定位 B 堵口
              </button>
              <button disabled={divertIdx < 0} onClick={() => divertIdx >= 0 && lab.seek(divertIdx)}>
                定位 B 侧沟分流
              </button>
              <button className="df-warn" disabled={lab.running} onClick={() => lab.removeKey("B")}>
                移开 B 关键堵口石
              </button>
              {lab.cursor !== lab.frames.length - 1 && (
                <button onClick={lab.goLive}>回到最新时刻</button>
              )}
            </div>
          </div>

          <div className="df-pair">
            <figure className="df-canvas-card df-card-a">
              <figcaption className="df-canvas-head">
                <span className="df-dot" style={{ background: PRESETS.A.color }} />
                <div className="df-canvas-title">
                  <strong>工况 A · {PRESETS.A.name}</strong>
                  <span>{PRESETS.A.ratioLabel} · 细料随水先行</span>
                </div>
                <StatusChips snap={frame.a} />
              </figcaption>
              <DebrisCanvas
                geom={lab.geom}
                snap={frame.a}
                runKey="A"
                interactive={lab.canInteract}
                onPick={lab.removeAt}
              />
              <figcaption className="df-canvas-foot">
                <span>存水 {snapshotBudget(frame.a).waterStored.toFixed(0)} t</span>
                <span>存固 {snapshotBudget(frame.a).solidStored.toFixed(0)} t</span>
                <span>出流 {frame.a.ledger.outWater.toFixed(0)} t 水 / {frame.a.ledger.outCoarse.toFixed(0)} t 粗</span>
              </figcaption>
            </figure>

            <figure className="df-canvas-card df-card-b">
              <figcaption className="df-canvas-head">
                <span className="df-dot" style={{ background: PRESETS.B.color }} />
                <div className="df-canvas-title">
                  <strong>工况 B · {PRESETS.B.name}</strong>
                  <span>{PRESETS.B.ratioLabel} · 颗粒支撑 · 堵口漫流</span>
                </div>
                <StatusChips snap={frame.b} />
              </figcaption>
              <DebrisCanvas
                geom={lab.geom}
                snap={frame.b}
                runKey="B"
                interactive={lab.canInteract}
                onPick={lab.removeAt}
              />
              <figcaption className="df-canvas-foot">
                <span>存水 {snapshotBudget(frame.b).waterStored.toFixed(0)} t</span>
                <span>存固 {snapshotBudget(frame.b).solidStored.toFixed(0)} t</span>
                <span>出流 {frame.b.ledger.outWater.toFixed(0)} t 水 / {frame.b.ledger.outCoarse.toFixed(0)} t 粗</span>
              </figcaption>
            </figure>
          </div>

          <div className="df-legend-bar">
            <span><i className="lg-water" />水 / 泥浆</span>
            <span><i className="lg-fine" />沉积细料</span>
            <span><i className="lg-rock" />可动粗碎石</span>
            <span><i className="lg-key" />堵口关键石（可点选）</span>
            <span><i className="lg-side" />侧沟分流点</span>
            <span className="df-legend-hint">暂停且位于最新帧时，可直接点击图中堵口石</span>
          </div>

          <section className="df-card df-replay">
            <h2>
              过程回放 <span>{lab.frames.length} 个帧 · 事件刻度可点击</span>
            </h2>
            <input
              className="df-scrub"
              aria-label="回放时间轴"
              type="range"
              min={0}
              max={Math.max(0, lab.frames.length - 1)}
              value={lab.cursor}
              onChange={(e) => lab.seek(Number(e.target.value))}
            />
            <div className="df-ticks">
              <div className="df-tick-row">
                <span className="df-tick-tag tag-a">A</span>
                {tickEvents
                  .filter((e) => e.run === "A")
                  .map((e) => (
                    <button
                      key={`a-${e.id}-${e.type}`}
                      className={`df-tick tick-a ${e.type === "blocked" ? "tick-block" : ""}`}
                      style={{ left: `${(e.t / maxT) * 100}%` }}
                      title={`A · ${e.label} @ ${e.t.toFixed(1)}s`}
                      onClick={() => lab.seekTime(e.t)}
                    />
                  ))}
              </div>
              <div className="df-tick-row">
                <span className="df-tick-tag tag-b">B</span>
                {tickEvents
                  .filter((e) => e.run === "B")
                  .map((e) => (
                    <button
                      key={`b-${e.id}-${e.type}`}
                      className={`df-tick tick-b ${e.type === "blocked" ? "tick-block" : ""} ${e.type === "intervene" ? "tick-intervene" : ""}`}
                      style={{ left: `${(e.t / maxT) * 100}%` }}
                      title={`B · ${e.label} @ ${e.t.toFixed(1)}s`}
                      onClick={() => lab.seekTime(e.t)}
                    />
                  ))}
              </div>
            </div>
            <BudgetChart frames={lab.frames} cursor={lab.cursor} />
            <p className="df-note">
              曲线与账本逐帧来自守恒模拟：固体 = 细料（悬浮+沉积）+ 粗碎石颗粒；流出按主沟南口 / 侧沟东口分别累计；人工移走的堵口石单列，守恒残差应接近 0。
            </p>
          </section>
        </section>

        <aside className="df-right">
          <section className="df-card">
            <h2>关键时刻对照</h2>
            <MilestoneTable frame={frame} onSeek={lab.seekTime} />
            <p className="df-note">
              所有时刻均由模拟实际触发；未发生的里程碑显示「未发生」，不预填、不把未定堵口画成已通过。点击时刻可跳到对应回放帧。
            </p>
          </section>
          <section className="df-card">
            <h2>固液分别账本</h2>
            <div className="df-budget-cols">
              <div>
                <h3 className="budget-h3 col-a">工况 A</h3>
                <BudgetReadout snap={frame.a} />
              </div>
              <div>
                <h3 className="budget-h3 col-b">工况 B</h3>
                <BudgetReadout snap={frame.b} />
              </div>
            </div>
          </section>
          <section className="df-card">
            <h2>观测日志</h2>
            <EventLog frame={frame} onSeek={lab.seekTime} />
          </section>
        </aside>
      </main>

      <section className="df-mechanics">
        {MECHANICS.map((m) => (
          <article className="df-mech-card" key={m.title}>
            <h3>{m.title}</h3>
            <p>{m.body}</p>
          </article>
        ))}
      </section>

      {lab.notice && (
        <div className="df-toast" role="status">
          <span>{lab.notice}</span>
          <button onClick={lab.clearNotice} aria-label="关闭提示">
            ×
          </button>
        </div>
      )}
    </div>
  );
}
