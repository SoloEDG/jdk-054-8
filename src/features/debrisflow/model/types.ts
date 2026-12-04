// 高含沙泥石流对照实验 —— 领域类型
// 坐标约定：网格单元 (ix, iy) 占据世界坐标 [ix, ix+1] × [iy, iy+1]，
// 单元中心为 (ix + 0.5, iy + 0.5)；1 个世界单位 = 1 m（网格边长 1 m）。

export const DF_W = 120;
export const DF_H = 84;
export const RHO_WATER = 1.0; // t/m^3
export const RHO_SOLID = 2.65; // t/m^3（碎石/细料密度）
export const NOMINAL_SLURRY_DENSITY = 1.2; // 泥水体积 -> 泥水质量的标定密度

export type RunKey = "A" | "B";

export type DfConfig = {
  seed: number;
  gravelCount: number; // 可动碎石块数
  gravelMaxD: number; // 碎石最大粒径 m
  slurryVolume: number; // 泥水体积 m^3（配料标定体积）
  mouthWidth: number; // 狭窄沟口净宽 m
};

export type SolidRatioPreset = {
  key: RunKey;
  short: string;
  name: string;
  ratioLabel: string;
  waterShare: number; // 水质量 / 总质量
  color: string; // 工况主色
  soft: string; // 浅色底
  description: string;
};

export type ParticleState =
  | "queued" // 初始流团中，尚未屈服起动
  | "moving"
  | "lodged" // 卡在沟口拱/堵口堆中
  | "deposited" // 已沉积（位置保留）
  | "exited" // 已流出边界
  | "removed"; // 被用户移走

export type DfParticle = {
  id: number;
  d: number; // 粒径 m
  r: number; // 半径 m
  mass: number; // t
  x: number;
  y: number;
  vx: number;
  vy: number;
  state: ParticleState;
  tone: number; // 岩石色差 0..1
  keyStone: boolean; // 本组最大块（拱顶关键石候选）
  anchored: boolean; // 人工干预后保留位置的沉积粗粒
  lodgeT: number | null;
};

export type DfEventType =
  | "startup" // 达到屈服条件，流团起动
  | "frontMouth" // 水/泥前缘到达沟口
  | "coarseMouth" // 粗碎石前缘到达沟口
  | "sorting" // 粗细分选显现
  | "blocked" // 沟口堵口形成（实测）
  | "seepage" // 水从堵口石堆渗过
  | "diversion" // 侧沟开始分流
  | "sideExit" // 侧沟流出边界
  | "mainExit" // 主沟流出边界
  | "restart" // 堵口再起动/溃决
  | "intervene"; // 用户移开堵口物

export type DfEvent = {
  id: number;
  t: number;
  type: DfEventType;
  run: RunKey;
  label: string;
  detail?: string;
  x?: number;
  y?: number;
  particleId?: number;
  frame?: number;
};

export type GateState = {
  blocked: boolean;
  lodgedIds: number[];
  keyId: number | null;
  seepFlux: number; // 堵口处当前渗流流量 m^3/s
  throughFlux: number; // 沟口断面当前过流 m^3/s
  head: number; // 沟口上游水深 m
  openFrac: number; // 干预后剩余过水比例 0..1
  manualBreach: boolean; // 人工移开关键石后的持久缺口（不再重新架堵）
  naturalBreachAt?: number;
};

export type DfLedger = {
  initWater: number;
  initFine: number;
  initCoarse: number;
  totalMass: number;
  outWater: number;
  outFine: number;
  outCoarse: number;
  removedCoarse: number;
  mainWaterOut: number;
  mainFineOut: number;
  mainCoarseOut: number;
  sideWaterOut: number;
  sideFineOut: number;
  sideCoarseOut: number;
};

export type DfRun = {
  key: RunKey;
  preset: SolidRatioPreset;
  cfg: DfConfig;
  z: Float64Array; // 地形高程 m（两工况共享同一 geometry 引用时不克隆）
  w: Float64Array; // 各格水体积 m^3（格面积 1 m^2，数值即水深 m）
  f: Float64Array; // 悬浮细料质量 t
  fd: Float64Array; // 沉积细料质量 t
  flowX: Float32Array; // 当地流速场 m/s
  flowY: Float32Array;
  particles: DfParticle[];
  gate: GateState;
  events: DfEvent[];
  ledger: DfLedger;
  time: number;
  eventSeq: number;
  rngState: number;
  started: boolean;
  startupT: number | null;
  yieldStress: number; // Pa
  drivingStress: number; // Pa
  yieldTimeConst: number; // s，孔压调整/屈服发展时间常数
  cvInitial: number; // 初始体积含沙量
  massWater: number;
  massFine: number;
  massCoarse: number;
  totalMass: number;
  waterFrontY: number;
  fineFrontY: number;
  coarseFrontY: number;
  sideWater: number;
  sideDivertVol: number; // 经鞍部溢入侧沟的累计水量 m^3
  sideDivertBlockVol: number; // 堵口形成后经鞍部溢入侧沟的水量 m^3
  seepTotal: number;
  flags: Record<string, boolean>;
};

// 回放帧：同一时刻 A/B 两个工况的完整快照
export type PairedFrame = {
  index: number;
  t: number;
  kind: "init" | "tick" | "intervention";
  a: DfSnapshot;
  b: DfSnapshot;
};

export type DfSnapshot = {
  time: number;
  w: Float64Array;
  f: Float64Array;
  fd: Float64Array;
  flowX: Float32Array;
  flowY: Float32Array;
  particles: DfParticle[];
  gate: GateState;
  events: DfEvent[];
  ledger: DfLedger;
  flags: Record<string, boolean>;
  started: boolean;
  startupT: number | null;
  yieldStress: number;
  drivingStress: number;
  cvInitial: number;
  massWater: number;
  massFine: number;
  massCoarse: number;
  totalMass: number;
  waterFrontY: number;
  fineFrontY: number;
  coarseFrontY: number;
  sideWater: number;
  sideDivertVol: number;
  sideDivertBlockVol: number;
  seepTotal: number;
};

export type DfBudget = {
  waterStored: number;
  fineStored: number;
  coarseStored: number;
  solidStored: number;
  totalStored: number;
  residual: number;
};

export const PRESETS: Record<RunKey, SolidRatioPreset> = {
  A: {
    key: "A",
    short: "A",
    name: "低固相 · 稀性泥石流",
    ratioLabel: "含水质量比 64%",
    waterShare: 0.64,
    color: "#2b7fb8",
    soft: "#e3f0f8",
    description: "水多、细料少：细颗粒随水先行，粗碎石滞后，沟口不易完全架堵。",
  },
  B: {
    key: "B",
    short: "B",
    name: "高固相 · 稠性泥石流",
    ratioLabel: "含水质量比 30%",
    waterShare: 0.3,
    color: "#c2611f",
    soft: "#fbe9da",
    description: "水少、细料与碎石多：颗粒相互支撑，达到屈服条件才整体起动，沟口易架桥堵口，水可渗过石堆。",
  },
};

export const MILESTONES: { type: DfEventType; label: string; hint: string }[] = [
  { type: "startup", label: "屈服起动", hint: "驱动应力超过屈服应力，流团开始运动" },
  { type: "frontMouth", label: "前缘到达沟口", hint: "水/泥前缘抵达狭窄沟口断面" },
  { type: "coarseMouth", label: "粗粒到达沟口", hint: "可动碎石前缘抵达沟口" },
  { type: "sorting", label: "粗细分选显现", hint: "细料随水超前，粗粒滞後并沉积" },
  { type: "blocked", label: "沟口堵口形成", hint: "碎石在窄口架桥，实测堵口堆成形" },
  { type: "seepage", label: "石堆渗流", hint: "水从停住的石堆孔隙渗过" },
  { type: "diversion", label: "侧沟开始分流", hint: "水位漫过侧沟口槛，进入侧沟" },
  { type: "sideExit", label: "侧沟流出边界", hint: "分流物质到达侧沟出口" },
  { type: "restart", label: "堵口再起动", hint: "水压溃决或人工移开关键石后恢复过流" },
  { type: "intervene", label: "人工移开堵口物", hint: "暂停后移除一块堵口石的操作时刻" },
];
