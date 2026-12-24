import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { HUES, assignHues, compareValues, keyText, layout, trend, type Axis, type Layout, type MarkRow, type Pane } from "./layout";
import { axisName, pillName, short, show } from "./data";
import { pillKey, type Explore, type Field, type Mark, type Pill, type Plan, type Result, type Value } from "./types";

type Placed = { m: MarkRow; cx: number; cy: number; box: [number, number, number, number]; parts?: number[] };
type Scale = (v: Value) => number;
const LABEL_LIMIT = 80;
const finite = (v: Value | undefined): v is number => typeof v === "number" && Number.isFinite(v);

function scale(axis: Axis, length: number, flip: boolean): Scale {
  if (axis.kind === "none") return () => length / 2;
  if (axis.kind === "band") {
    const at = new Map(axis.domain.map((v, i) => [keyText(v), i])), step = length / Math.max(1, axis.domain.length);
    return v => (at.has(keyText(v)) ? (at.get(keyText(v))! + .5) * step : NaN);
  }
  const f = axis.log ? Math.log10 : (v: number) => v, a = f(axis.min), b = f(axis.max);
  return v => {
    if (!finite(v) || axis.log && v <= 0) return NaN;
    const t = (f(v) - a) / (b - a);
    return flip ? length * (1 - t) : length * t;
  };
}
const bandwidth = (axis: Axis, length: number) => axis.kind === "band" ? length / Math.max(1, axis.domain.length) : length;

/** Hues persist per field for the life of the page, so filtering never repaints what is left. */
const hueMemory = new Map<string, Map<string, number>>();
export function hues(field: string, values: Value[], runs: string[] = []) {
  let known = hueMemory.get(field);
  if (!known) hueMemory.set(field, known = new Map());
  // Runs match the chips in the Data card.
  if (field === "@run") { known.clear(); runs.slice(0, HUES).forEach((r, i) => known.set(r, i)); return known; }
  return assignHues(known, values);
}

type Selection = { mark: MarkRow; dims: { pill: Pill; value: Value; bin: number | null }[] };
export type ChartProps = {
  explore: Explore; mark: Exclude<Mark, "auto">; plan: Plan; result: Result; fields: Map<string, Field>; runOrder: string[];
  onSelect?: (s: Selection["dims"]) => void; onBrush?: (pill: Pill, min: number, max: number) => void;
  svgRef?: RefObject<SVGSVGElement | null>; compact?: boolean;
};

export default function Chart({ explore, mark, plan, result, fields, runOrder, onSelect, onBrush, svgRef, compact }: ChartProps) {
  const host = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  useLayoutEffect(() => {
    const read = () => setWidth(Math.max(280, host.current!.clientWidth));
    read();
    const watch = new ResizeObserver(read);
    watch.observe(host.current!);
    return () => watch.disconnect();
  }, []);
  const view = useMemo(() => layout(explore, mark, plan, result), [explore, mark, plan, result]);
  const colorPill = explore.shelves.color[0], sizePill = explore.shelves.size[0];
  const slots = useMemo(() => colorPill && !view.colorRange ? hues(colorPill.field, view.colors, runOrder) : null, [view, colorPill?.field, runOrder]);
  const typeOf = (p: Pill) => p.role === "measure" ? "num" : fields.get(p.field)?.type ?? "text";
  const colorOf = (v: Value) => {
    if (!colorPill) return "var(--vz-s1)";
    if (view.colorRange) return rampColor(v, view.colorRange);
    const slot = slots?.get(keyText(v));
    return slot === undefined || v === null ? "var(--vz-other)" : `var(--vz-s${slot + 1})`;
  };
  const series = useMemo(() => [...new Set(view.panes.flatMap(p => p.marks.map(m => m.series)))].sort(), [view]);

  const rowHead = Math.min(110, width * .2), headerW = view.rowPills.length * rowHead;
  const yBand = view.yAxes.some(a => a.kind === "band"), yNone = view.yAxes.every(a => a.kind === "none");
  const longest = yBand ? Math.max(...view.yAxes.flatMap(a => a.domain.map(v => show(v, a.pill ? typeOf(a.pill) : "text").length))) : 0;
  const axisW = yNone ? 8 : yBand ? Math.min(width * .3, 30 + Math.min(26, longest) * 6.4) : 66;
  const left = headerW + axisW, top = view.colPills.length * 22 + 8;
  const nCols = view.xDomains.length, nRows = view.yDomains.length;
  const xBandCount = Math.max(1, ...view.xDomains.map(([a]) => a.kind === "band" ? a.domain.length : 1));
  const wide = view.mark === "text" ? 64 : view.mark === "bar" && !view.stacked && series.length > 1 ? Math.min(90, series.length * 7 + 6) : 14;
  const paneW = Math.max(nCols > 1 ? 130 : 180, xBandCount * wide, (width - left - 14) / nCols);
  const base = compact ? 230 : nRows === 1 ? 380 : nRows === 2 ? 230 : nRows <= 4 ? 170 : 130;
  const heights = view.yDomains.map(([a]) => a.kind === "band" ? Math.max(a.domain.length * (view.mark === "bar" && !view.stacked && series.length > 1 ? Math.min(60, series.length * 7 + 8) : 24), Math.min(60, base)) : a.kind === "none" ? 90 : base);
  const gap = 10, tops = heights.map((_, i) => top + heights.slice(0, i).reduce((s, h) => s + h + gap, 0));
  const bottom = tops[nRows - 1] + heights[nRows - 1];
  const xTexts = view.xDomains.flatMap(([a]) => a.kind === "band" ? a.domain.map(v => show(v, a.pill ? typeOf(a.pill) : "text")) : []);
  const crowded = Math.max(0, ...xTexts.map(t => t.length)) * 6.6 > (paneW - gap) / xBandCount - 4;
  const axisH = view.xAxes.every(a => a.kind === "none") ? 8 : crowded ? 26 + Math.min(18, Math.max(...xTexts.map(t => t.length))) * 5 : 44;
  const totalW = left + nCols * paneW, totalH = bottom + axisH;

  const [hover, setHover] = useState<{ pane: Pane; items: Placed[]; x: number; y: number } | null>(null);
  useEffect(() => setHover(null), [view]);
  const details = (m: MarkRow) => {
    const seen = new Set<string>(), out: { pill: Pill; name: string; text: string }[] = [];
    for (const shelf of ["columns", "rows", "color", "size", "label", "detail", "tooltip"] as const) for (const pill of explore.shelves[shelf]) {
      const key = pillKey(pill), at = plan.index.get(key);
      if (at === undefined || seen.has(key)) continue;
      seen.add(key);
      const field = fields.get(pill.field);
      if (pill.role === "dimension") {
        const d = result.dimensions[at], v = d.values[m.i];
        out.push({ pill, name: pillName(pill, field), text: d.bin && finite(v) ? `${show(v)} to ${show(v + d.bin)}` : show(v, d.type) });
      } else out.push({ pill, name: pillName({ ...pill, calc: "none" }, field), text: show(result.measures[at][m.i]) + (["count", "countd"].includes(pill.agg) || !field?.unit || field.name === "@rows" ? "" : ` ${field.unit}`) });
    }
    return out;
  };
  const choose = (m: MarkRow) => onSelect?.(plan.dims.map((pill, k) => ({ pill, value: result.dimensions[k].values[m.i], bin: result.dimensions[k].bin })));
  const boxParts = (m: MarkRow, pill: Pill | null) => pill?.role === "measure"
    ? ["p05", "p25", "median", "p75", "p95"].map(a => result.measures[plan.index.get(`m:${pill.field}:${a}`) ?? -1]?.[m.i] ?? NaN) as number[] : null;

  const describe = [...explore.shelves.rows, ...explore.shelves.columns].map(p => pillName(p, fields.get(p.field))).join(" by ");
  return <div className="vx-chart">
    {colorPill && <div className="vx-legend" aria-label="Color legend">
      <b>{pillName(colorPill, fields.get(colorPill.field))}</b>
      {view.colorRange ? <span className="vx-ramp"><i style={{ background: view.colorRange[0] < 0 && view.colorRange[1] > 0
        ? "linear-gradient(90deg, var(--vz-neg), var(--vz-mid), var(--vz-pos))" : "linear-gradient(90deg, var(--vz-low), var(--vz-high))" }} />
        <em>{show(view.colorRange[0])}</em><em>{show(view.colorRange[1])}</em></span>
        : <>{view.colors.slice(0, 24).map(v => <button key={keyText(v)} disabled={!onSelect} title="Keep or exclude this value"
          onClick={() => onSelect?.([{ pill: colorPill, value: v, bin: null }])}><i style={{ background: colorOf(v) }} />{show(v, typeOf(colorPill))}</button>)}
          {view.colors.length > 24 && <span>and {view.colors.length - 24} more</span>}
          {view.colors.length > HUES && <span className="vx-hint">Only {HUES} values get their own color; the rest are gray. Filter this field to compare others.</span>}</>}
    </div>}
    {sizePill && view.sizeRange && <p className="vx-hint">Size: {pillName(sizePill, fields.get(sizePill.field))}, {short(view.sizeRange[0])} to {short(view.sizeRange[1])}</p>}
    <div className="vx-scroll" ref={host} onPointerLeave={() => setHover(null)}>
      <svg ref={svgRef} width={totalW} height={totalH} role="group" aria-label={`${describe}. ${result.marks} marks. The Summary table lists every value.`}>
        {view.colPills.map((p, level) => <g key={p.id}>{Array.from({ length: nCols }, (_, c) => {
          const at = Math.floor(c / view.xAxes.length), value = view.cols[at][level];
          const first = c === 0 || c % view.xAxes.length === 0 && view.cols[at - 1].slice(0, level + 1).some((v, k) => v !== view.cols[at][k]);
          return first && <Clip key={c} x={left + c * paneW + 4} y={16 + level * 22} width={paneW * view.xAxes.length - 8} text={show(value, typeOf(p))} className="vx-head" />;
        })}</g>)}
        {view.rowPills.map((p, level) => <g key={p.id}>{Array.from({ length: nRows }, (_, r) => {
          const at = Math.floor(r / view.yAxes.length), value = view.rows[at][level];
          const first = r === 0 || r % view.yAxes.length === 0 && view.rows[at - 1].slice(0, level + 1).some((v, k) => v !== view.rows[at][k]);
          return first && <Clip key={r} x={level * rowHead} y={tops[r] + 14} width={rowHead - 8} text={show(value, typeOf(p))} className="vx-head" />;
        })}</g>)}
        {view.yDomains.map(([axis], r) => <YAxis key={r} axis={axis} x={left} top={tops[r]} height={heights[r]} width={axisW} title={axis.pill ? axisName(axis.pill, fields.get(axis.pill.field)) : ""} type={axis.pill ? typeOf(axis.pill) : "num"} />)}
        {view.xDomains.map(([axis], c) => <XAxis key={c} axis={axis} x={left + c * paneW} width={paneW - gap} y={bottom} height={axisH} crowded={crowded} title={axis.pill ? axisName(axis.pill, fields.get(axis.pill.field)) : ""} type={axis.pill ? typeOf(axis.pill) : "num"} />)}
        {view.panes.map(p => <PaneView key={`${p.row}:${p.col}`} pane={p} view={view} explore={explore} result={result} plan={plan} series={series}
          x={left + p.col * paneW} y={tops[p.row]} width={paneW - gap} height={heights[p.row]} colorOf={colorOf} boxParts={boxParts}
          labelText={v => show(v, explore.shelves.label[0] ? typeOf(explore.shelves.label[0]) : "num")} hovered={hover?.pane === p ? hover.items : null}
          onHover={(items, x, y) => setHover(items.length ? { pane: p, items, x, y } : null)} onSelect={onSelect && choose} onBrush={onBrush} />)}
      </svg>
      {hover && <div className="vx-tip" role="status" style={{ left: Math.min(hover.x + 14, Math.max(0, (host.current?.scrollLeft ?? 0) + width - 250)), top: hover.y + 14 }}>
        {hover.items.length === 1 ? details(hover.items[0].m).map(d => <div key={d.pill.id}><strong>{d.text}</strong><span>{d.name}</span></div>)
          : <LineTip items={hover.items} view={view} details={details} colorOf={colorOf} />}
      </div>}
    </div>
    {view.hiddenPanes > 0 && <p className="vx-hint" role="status">{view.hiddenPanes} more panes are not drawn. Filter a field on Columns or Rows, or move it to Color.</p>}
  </div>;
}

function LineTip({ items, view, details, colorOf }: { items: Placed[]; view: Layout; details: (m: MarkRow) => { pill: Pill; name: string; text: string }[]; colorOf: (v: Value) => string }) {
  const first = details(items[0].m), axis = view.xAxes[0].pill;
  const at = first.find(d => axis && pillKey(d.pill) === pillKey(axis));
  return <>{at && <b>{at.name}: {at.text}</b>}{items.slice(0, 12).map((p, i) => {
    const d = details(p.m), measure = d.find(q => q.pill.role === "measure"), names = d.filter(q => q.pill.role === "dimension" && q !== d.find(z => axis && pillKey(z.pill) === pillKey(axis)));
    return <div key={i}><i style={{ background: colorOf(p.m.color) }} /><strong>{measure?.text}</strong><span>{names.map(q => q.text).join(", ")}</span></div>;
  })}{items.length > 12 && <span>and {items.length - 12} more</span>}</>;
}

function rampColor(v: Value, [lo, hi]: [number, number]) {
  if (!finite(v)) return "var(--vz-other)";
  if (lo < 0 && hi > 0) {
    const t = Math.min(1, Math.abs(v) / Math.max(-lo, hi)) * 100;
    return `color-mix(in oklab, ${v < 0 ? "var(--vz-neg)" : "var(--vz-pos)"} ${t.toFixed(1)}%, var(--vz-mid))`;
  }
  return `color-mix(in oklab, var(--vz-high) ${(hi > lo ? 100 * (v - lo) / (hi - lo) : 60).toFixed(1)}%, var(--vz-low))`;
}
function Clip({ x, y, width, text, className, anchor }: { x: number; y: number; width: number; text: string; className?: string; anchor?: "end" | "middle" }) {
  const room = Math.max(2, Math.floor(width / 6.4));
  return <text x={x} y={y} className={className} textAnchor={anchor}>{text.length > room ? <>{text.slice(0, room - 1)}…<title>{text}</title></> : text}</text>;
}
function YAxis({ axis, x, top, height, width, title, type }: { axis: Axis; x: number; top: number; height: number; width: number; title: string; type: "num" | "text" | "bool" }) {
  const s = scale(axis, height, true), step = bandwidth(axis, height);
  if (axis.kind === "none") return null;
  const middle = top + height / 2;
  return <g className="vx-axis">
    {axis.kind === "band" ? axis.domain.map((v, i) => <Clip key={i} x={x - 8} y={top + (i + .5) * step + 4} width={width - 22} text={show(v, type)} anchor="end" />)
      : axis.ticks.map(t => <text key={t} x={x - 8} y={top + s(t) + 4} textAnchor="end">{short(t)}</text>)}
    <text transform={`translate(${x - width + 11} ${middle}) rotate(-90)`} textAnchor="middle" className="vx-title">{title.length * 6 > height ? title.slice(0, Math.max(3, Math.floor(height / 6) - 1)) + "…" : title}<title>{title}</title></text>
  </g>;
}
function XAxis({ axis, x, width, y, height, crowded, title, type }: { axis: Axis; x: number; width: number; y: number; height: number; crowded: boolean; title: string; type: "num" | "text" | "bool" }) {
  if (axis.kind === "none") return null;
  const s = scale(axis, width, false), step = bandwidth(axis, width);
  const every = Math.max(1, Math.ceil((crowded ? 13 : 1) / step));
  const visible = axis.ticks.filter((_, i) => i % Math.max(1, Math.ceil(axis.ticks.length * 46 / width)) === 0);
  return <g className="vx-axis">
    {axis.kind === "band" ? axis.domain.map((v, i) => {
      if (i % every) return null;
      const text = show(v, type), at = x + (i + .5) * step;
      return crowded ? <text key={i} transform={`translate(${at + 4} ${y + 12}) rotate(-50)`} textAnchor="end">{text.length > 18 ? text.slice(0, 17) + "…" : text}<title>{text}</title></text>
        : <text key={i} x={at} y={y + 17} textAnchor="middle">{text}</text>;
    }) : visible.map(t => <text key={t} x={x + s(t)} y={y + 17} textAnchor="middle">{short(t)}</text>)}
    <Clip x={x + width / 2} y={y + height - 6} width={width} text={title} anchor="middle" className="vx-title" />
  </g>;
}

type PaneProps = {
  pane: Pane; view: Layout; explore: Explore; result: Result; plan: Plan; series: string[]; x: number; y: number; width: number; height: number;
  colorOf: (v: Value) => string; boxParts: (m: MarkRow, p: Pill | null) => number[] | null; labelText: (v: Value) => string; hovered: Placed[] | null;
  onHover: (items: Placed[], x: number, y: number) => void; onSelect?: (m: MarkRow) => void; onBrush?: (pill: Pill, min: number, max: number) => void;
};
const PaneView = memo(function PaneView({ pane, view, explore, result, plan, series, x, y, width, height, colorOf, boxParts, labelText, hovered, onHover, onSelect, onBrush }: PaneProps) {
  const [xa] = view.xDomains[pane.col], [ya] = view.yDomains[pane.row];
  const sx = scale(xa, width, false), sy = scale(ya, height, true);
  const horizontal = xa.kind === "linear" && xa.pill?.role === "measure" && ya.kind !== "linear";
  const connected = view.mark === "line" || view.mark === "area";
  const valueAxis = horizontal ? xa : ya;
  const { placed, lines } = useMemo(() => {
    const out: Placed[] = [], dodge = view.mark === "bar" && !view.stacked && series.length > 1;
    const slot = new Map(series.map((s, i) => [s, i]));
    const bx = bandwidth(xa, width), by = bandwidth(ya, height);
    const binOf = (a: Axis) => a.pill?.role === "dimension" && a.pill.continuous ? result.dimensions[plan.index.get(pillKey(a.pill))!]?.bin : null;
    const xBin = binOf(xa), yBin = binOf(ya);
    const [slo, shi] = view.sizeRange ?? [0, 0];
    for (const m of pane.marks) {
      let cx = sx(m.x), cy = sy(m.y);
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) { if (connected) out.push({ m, cx, cy: NaN, box: [0, 0, 0, 0] }); continue; }
      let box: Placed["box"] = [cx - 6, cy - 6, 12, 12], parts: number[] | undefined;
      if (view.mark === "bar") {
        const lane = (center: number, band: number): [number, number] => {
          if (!dodge) { const t = Math.min(24, band * .72); return [center - t / 2, Math.max(1, t)]; }
          const each = Math.min(24, band * .84 / series.length), start = center - each * series.length / 2;
          return [start + slot.get(m.series)! * each, Math.max(1, each - (each > 5 ? 2 : 0))];
        };
        const zero = (a: Axis) => Math.min(a.max, Math.max(a.min, 0));
        if (horizontal) {
          const from = sx(m.x0 ?? zero(xa)), [py, ph] = lane(cy, by);
          box = [Math.min(from, cx), py, Math.max(1, Math.abs(cx - from) - (view.stacked ? 2 : 0)), ph];
        } else {
          const from = ya.kind === "linear" ? sy(m.y0 ?? zero(ya)) : height;
          let [px, pw] = lane(cx, xa.kind === "linear" ? 9 : bx);
          if (xBin && finite(m.x)) { px = cx + 1; pw = Math.max(1, sx(m.x + xBin) - cx - 2); cx = px + pw / 2; }
          box = [px, Math.min(from, cy), pw, Math.max(1, Math.abs(cy - from) - (view.stacked ? 2 : 0))];
        }
      } else if (view.mark === "heat") {
        const w = xBin && finite(m.x) ? sx(m.x + xBin) - cx : xa.kind === "linear" ? 10 : bx, h = yBin && finite(m.y) ? cy - sy(m.y + yBin) : ya.kind === "linear" ? 10 : by;
        box = [xBin ? cx : cx - w / 2, yBin ? cy - h : cy - h / 2, Math.max(1, w - 2), Math.max(1, h - 2)];
      } else if (view.mark === "circle") {
        const r = m.size === null ? 4 : 3 + 13 * Math.sqrt(shi > slo ? (m.size - slo) / (shi - slo) : .5);
        box = [cx - r, cy - r, 2 * r, 2 * r];
      } else if (view.mark === "box") {
        const five = boxParts(m, valueAxis.pill);
        if (!five) continue;
        parts = five.map(v => (horizontal ? sx : sy)(v));
        const band = horizontal ? by : bx, each = Math.min(34, band * .8 / series.length), offset = (slot.get(m.series)! - (series.length - 1) / 2) * each;
        const lo = Math.min(...parts), size = Math.max(...parts) - lo;
        box = horizontal ? [lo, cy + offset - each * .4, size, each * .8] : [cx + offset - each * .4, lo, each * .8, size];
      } else if (view.mark === "text") box = [cx - Math.min(60, bx) / 2, cy - 9, Math.min(60, bx), 18];
      out.push({ m, cx, cy, box, parts });
    }
    const groups = new Map<string, Placed[]>();
    if (connected) for (const p of out) { const g = groups.get(p.m.series); if (g) g.push(p); else groups.set(p.m.series, [p]); }
    const index = xa.kind === "band" ? new Map(xa.domain.map((v, i) => [keyText(v), i])) : null;
    for (const g of groups.values()) g.sort((a, b) => horizontal ? compareValues(a.m.y, b.m.y) : index ? index.get(keyText(a.m.x))! - index.get(keyText(b.m.x))! : compareValues(a.m.x, b.m.x));
    return { placed: out, lines: [...groups.values()] };
  }, [pane, view, width, height, series, result, plan]);

  const [brush, setBrush] = useState<[number, number] | null>(null);
  const press = useRef<number | null>(null), step = useRef(-1);
  const local = (e: PointerEvent<SVGRectElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    return [e.clientX - b.left, e.clientY - b.top];
  };
  const visible = useMemo(() => placed.filter(p => Number.isFinite(p.cy)), [placed]);
  function find(px: number, py: number): Placed[] {
    if (connected && !horizontal) {
      let best: Placed | null = null;
      for (const p of visible) if (!best || Math.abs(p.cx - px) < Math.abs(best.cx - px)) best = p;
      return best ? visible.filter(p => Math.abs(p.cx - best.cx) < .01).sort((a, b) => a.cy - b.cy) : [];
    }
    if (view.mark === "circle" || connected) {
      let best: Placed | null = null, near = 24;
      for (const p of visible) { const d = Math.hypot(p.cx - px, p.cy - py) - p.box[2] / 2 + 4; if (d < near) { near = d; best = p; } }
      return best ? [best] : [];
    }
    const hit = visible.filter(({ box: [a, b, w, h] }) => px >= a - 3 && px <= a + w + 3 && py >= b - 3 && py <= b + h + 3);
    return hit.length ? [hit.reduce((a, b) => Math.hypot(a.box[0] + a.box[2] / 2 - px, a.box[1] + a.box[3] / 2 - py) <= Math.hypot(b.box[0] + b.box[2] / 2 - px, b.box[1] + b.box[3] / 2 - py) ? a : b)] : [];
  }
  const canBrush = !!onBrush && xa.kind === "linear" && xa.pill && xa.pill.calc === "none";
  const invert = (px: number) => {
    const t = Math.min(1, Math.max(0, px / width));
    return xa.log ? 10 ** (Math.log10(xa.min) + t * (Math.log10(xa.max) - Math.log10(xa.min))) : xa.min + t * (xa.max - xa.min);
  };
  function keys(e: KeyboardEvent) {
    if (!["ArrowRight", "ArrowLeft", "Enter"].includes(e.key) || !visible.length) return;
    e.preventDefault();
    if (e.key === "Enter") { if (visible[step.current]) onSelect?.(visible[step.current].m); return; }
    step.current = (step.current + (e.key === "ArrowRight" ? 1 : -1) + visible.length) % visible.length;
    const p = visible[step.current];
    onHover([p], x + p.cx, y + p.cy);
  }

  const reference = useMemo(() => {
    if (explore.reference === "none" || valueAxis.kind !== "linear") return null;
    if (explore.reference === "constant") return explore.constant;
    const v = pane.marks.flatMap(m => { const a = horizontal ? m.x : m.y, b = (horizontal ? m.x0 : m.y0) ?? 0; return finite(a) ? [a - b] : []; }).sort((a, b) => a - b);
    if (!v.length) return null;
    return explore.reference === "average" ? v.reduce((a, b) => a + b, 0) / v.length : (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2;
  }, [pane, explore.reference, explore.constant]);
  const fit = useMemo(() => explore.trend && xa.kind === "linear" && ya.kind === "linear" && !xa.log && !ya.log
    ? trend(pane.marks.flatMap(m => finite(m.x) && finite(m.y) ? [[m.x, m.y] as [number, number]] : [])) : null, [pane, explore.trend]);
  const clip = `vx-${view.panes.length}-${pane.row}-${pane.col}-${Math.round(width)}-${Math.round(height)}`;
  const refAt = reference === null ? NaN : horizontal ? sx(reference) : sy(reference);
  const wantLabels = explore.labels || explore.shelves.label.length > 0;
  const textOf = (p: Placed) => {
    if (explore.shelves.label.length) return labelText(p.m.label);
    const v = horizontal ? p.m.x : p.m.y, b = (horizontal ? p.m.x0 : p.m.y0) ?? 0;
    return view.mark === "heat" ? finite(p.m.color) ? short(p.m.color) : "" : finite(v) && valueAxis.kind === "linear" ? short(v - b) : "";
  };
  return <g transform={`translate(${x} ${y})`} className="vx-pane">
    <defs><clipPath id={clip}><rect x="-6" y="-6" width={width + 12} height={height + 12} /></clipPath></defs>
    {ya.kind === "linear" && ya.ticks.map(t => <line key={t} className="vz-gridline" x1="0" x2={width} y1={sy(t)} y2={sy(t)} />)}
    {xa.kind === "linear" && (horizontal || view.mark === "circle") && xa.ticks.map(t => <line key={t} className="vz-gridline" x1={sx(t)} x2={sx(t)} y1="0" y2={height} />)}
    <path className="vx-base" d={horizontal ? `M${sx(Math.max(xa.min, Math.min(0, xa.max)))},0V${height}` : `M0,${height}H${width}`} />
    <g clipPath={`url(#${clip})`}>
      {view.mark === "bar" && placed.map((p, i) => <path key={i} d={barPath(p.box, view.stacked ? "none" : horizontal ? (p.m.x as number) < 0 ? "left" : "right" : (p.m.y as number) < 0 ? "bottom" : "top")} style={{ fill: colorOf(p.m.color) }} />)}
      {view.mark === "heat" && placed.map((p, i) => <rect key={i} x={p.box[0]} y={p.box[1]} width={p.box[2]} height={p.box[3]} rx="2" className={p.m.color === null ? "vx-null" : ""} style={p.m.color === null ? undefined : { fill: colorOf(p.m.color) }} />)}
      {connected && lines.map((line, i) => <g key={i} style={{ color: colorOf(line[0].m.color) }}>
        {view.mark === "area" && runsOf(line).map((part, k) => <path key={k} fill="currentColor" fillOpacity={view.stacked ? .75 : .12} d={areaPath(part, horizontal, sx, sy, horizontal ? xa : ya)} />)}
        {explore.shelves.color[0]?.continuous
          ? line.slice(1).map((p, k) => Number.isFinite(p.cy) && Number.isFinite(line[k].cy) && <path key={k} d={`M${line[k].cx},${line[k].cy}L${p.cx},${p.cy}`} strokeWidth="2" style={{ stroke: colorOf(p.m.color) }} />)
          : <path d={runsOf(line).map(part => part.map((p, k) => `${k ? "L" : "M"}${p.cx.toFixed(1)},${p.cy.toFixed(1)}`).join("")).join("")} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />}
        {runsOf(line).filter(part => part.length === 1 || line.length <= 12).flat().map((p, k) => <circle key={k} cx={p.cx} cy={p.cy} r="3.5" fill="currentColor" />)}
      </g>)}
      {view.mark === "circle" && placed.map((p, i) => <circle key={i} cx={p.cx} cy={p.cy} r={p.box[2] / 2} className="vx-dot" fillOpacity={placed.length > 400 ? .55 : .9} style={{ fill: colorOf(p.m.color) }} />)}
      {view.mark === "box" && placed.map((p, i) => p.parts && <BoxMark key={i} p={p} horizontal={horizontal} color={colorOf(p.m.color)} />)}
      {view.mark === "text" && placed.map((p, i) => explore.shelves.label.length
        ? <text key={i} x={p.cx} y={p.cy + 4} textAnchor="middle" className="vx-value">{labelText(p.m.label)}</text>
        : <rect key={i} x={p.cx - 5} y={p.cy - 5} width="10" height="10" rx="2" style={{ fill: colorOf(p.m.color) }} />)}
      {fit && <path className="vx-reference" d={`M${sx(xa.min)},${sy(fit.slope * xa.min + fit.intercept)}L${sx(xa.max)},${sy(fit.slope * xa.max + fit.intercept)}`} />}
      {Number.isFinite(refAt) && <path className="vx-reference" d={horizontal ? `M${refAt},0V${height}` : `M0,${refAt}H${width}`} />}
      {hovered && connected && hovered[0] && <line className="vx-cross" x1={hovered[0].cx} x2={hovered[0].cx} y1="0" y2={height} />}
      {hovered?.map((p, i) => connected || view.mark === "circle" ? <circle key={i} cx={p.cx} cy={p.cy} r={Math.max(5, p.box[2] / 2 + 1)} className="vx-lift" />
        : <rect key={i} x={p.box[0] - 1} y={p.box[1] - 1} width={p.box[2] + 2} height={p.box[3] + 2} rx="3" className="vx-lift" />)}
      {brush && <rect className="vx-brush" x={Math.min(...brush)} width={Math.abs(brush[1] - brush[0])} y="0" height={height} />}
    </g>
    {wantLabels && view.mark !== "text" && view.mark !== "box" && (connected ? lines.flatMap(l => { const seen = l.filter(p => Number.isFinite(p.cy)); return seen.slice(-1); }) : visible.length <= LABEL_LIMIT ? visible : []).map((p, i) => {
      const text = textOf(p), inside = view.mark === "heat" || view.stacked && !connected;
      if (!text || inside && (p.box[2] < text.length * 6.5 + 6 || p.box[3] < 14)) return null;
      return inside ? <text key={i} x={p.box[0] + p.box[2] / 2} y={p.box[1] + p.box[3] / 2 + 4} textAnchor="middle" className="vx-inside">{text}</text>
        : horizontal ? <text key={i} x={p.cx + 6} y={p.box[1] + p.box[3] / 2 + 4} className="vx-value">{text}</text>
        : <text key={i} x={connected ? p.cx - 4 : p.box[0] + p.box[2] / 2} y={Math.max(10, p.box[1] - 4)} textAnchor={connected ? "end" : "middle"} className="vx-value">{text}</text>;
    })}
    {Number.isFinite(refAt) && <text className="vx-value" x={horizontal ? refAt + 4 : width - 2} y={horizontal ? 10 : refAt - 5} textAnchor={horizontal ? "start" : "end"}>{explore.reference === "average" ? "Average" : explore.reference === "median" ? "Median" : "Reference"} {short(Number(reference!.toPrecision(4)))}</text>}
    {fit && <text className="vx-value" x="6" y="12">Trend: R² {fit.r2.toFixed(3)}, slope {short(Number(fit.slope.toPrecision(3)))}</text>}
    <rect width={width} height={height} fill="transparent" tabIndex={visible.length ? 0 : -1} className="vx-hit" style={{ cursor: canBrush ? "crosshair" : onSelect ? "pointer" : undefined }}
      aria-label={`${visible.length} marks. Arrow keys read values, Enter filters.`} role="application" onKeyDown={keys} onBlur={() => onHover([], 0, 0)}
      onPointerDown={e => { if (e.button === 0 && canBrush && e.pointerType !== "touch") { press.current = local(e)[0]; e.currentTarget.setPointerCapture(e.pointerId); } }}
      onPointerMove={e => {
        const [px, py] = local(e);
        if (press.current !== null && Math.abs(px - press.current) > 6) { setBrush([Math.max(0, press.current), Math.min(width, Math.max(0, px))]); onHover([], 0, 0); return; }
        if (press.current === null) onHover(find(px, py), x + px, y + py);
      }}
      onPointerCancel={() => { press.current = null; setBrush(null); }}
      onPointerUp={e => {
        const [px, py] = local(e);
        if (brush && xa.pill) onBrush?.(xa.pill, ...([invert(brush[0]), invert(brush[1])].sort((a, b) => a - b).map(v => Number(v.toPrecision(6))) as [number, number]));
        else { const hit = find(px, py); const nearest = hit.reduce<Placed | null>((a, b) => !a || Math.abs(b.cy - py) < Math.abs(a.cy - py) ? b : a, null); if (nearest) onSelect?.(nearest.m); }
        press.current = null; setBrush(null);
      }} />
  </g>;
});

/** Contiguous stretches; a missing value stays a gap. */
function runsOf(line: Placed[]) {
  const out: Placed[][] = [[]];
  for (const p of line) if (Number.isFinite(p.cy)) out[out.length - 1].push(p); else if (out[out.length - 1].length) out.push([]);
  return out.filter(p => p.length);
}
function areaPath(part: Placed[], horizontal: boolean, sx: Scale, sy: Scale, axis: Axis) {
  const zero = axis.log ? axis.min : Math.min(axis.max, Math.max(axis.min, 0));
  const there = part.map((p, k) => `${k ? "L" : "M"}${p.cx},${p.cy}`).join("");
  const back = [...part].reverse().map(p => horizontal ? `L${sx(p.m.x0 ?? zero)},${p.cy}` : `L${p.cx},${sy(p.m.y0 ?? zero)}`).join("");
  return there + back + "Z";
}
function barPath([x, y, w, h]: Placed["box"], end: "top" | "bottom" | "left" | "right" | "none") {
  const r = end === "none" ? 0 : Math.min(4, w / 2, h / 2);
  const c = { tl: end === "top" || end === "left", tr: end === "top" || end === "right", br: end === "bottom" || end === "right", bl: end === "bottom" || end === "left" };
  const q = (on: boolean) => on ? r : 0;
  return `M${x + q(c.tl)},${y}H${x + w - q(c.tr)}q${q(c.tr)},0 ${q(c.tr)},${q(c.tr)}V${y + h - q(c.br)}q0,${q(c.br)} ${-q(c.br)},${q(c.br)}H${x + q(c.bl)}q${-q(c.bl)},0 ${-q(c.bl)},${-q(c.bl)}V${y + q(c.tl)}q0,${-q(c.tl)} ${q(c.tl)},${-q(c.tl)}Z`;
}
function BoxMark({ p, horizontal, color }: { p: Placed; horizontal: boolean; color: string }) {
  const [a, b, c, d, e] = p.parts!, [x, y, w, h] = p.box;
  if (!p.parts!.every(Number.isFinite)) return null;
  const line = (at: number, inset = 0) => horizontal ? `M${at},${y + inset}V${y + h - inset}` : `M${x + inset},${at}H${x + w - inset}`;
  const whisker = (from: number, to: number) => horizontal ? `M${from},${y + h / 2}H${to}` : `M${x + w / 2},${from}V${to}`;
  const inset = (horizontal ? h : w) * .25;
  return <g fill="none" strokeWidth="1.5" style={{ stroke: color }}>
    <path d={whisker(a, b) + whisker(d, e) + line(a, inset) + line(e, inset)} />
    <rect x={horizontal ? Math.min(b, d) : x} y={horizontal ? y : Math.min(b, d)} width={horizontal ? Math.abs(d - b) : w} height={horizontal ? h : Math.abs(d - b)} rx="2" style={{ fill: color }} fillOpacity=".25" />
    <path d={line(c)} strokeWidth="2.5" />
  </g>;
}

/** Copy resolved colors into a standalone SVG, then draw it to a PNG. */
export async function downloadPng(svg: SVGSVGElement, name: string) {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const from = svg.querySelectorAll<SVGElement>("*"), to = copy.querySelectorAll<SVGElement>("*");
  from.forEach((el, i) => {
    const s = getComputedStyle(el);
    for (const p of ["fill", "stroke", "fill-opacity", "stroke-width", "stroke-dasharray", "font", "opacity"]) to[i].style.setProperty(p, s.getPropertyValue(p));
  });
  copy.querySelectorAll(".vx-hit").forEach(el => el.remove());
  copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  const w = svg.width.baseVal.value, h = svg.height.baseVal.value, ratio = Math.min(2, 8000 / Math.max(w, h));
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(copy)], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    await new Promise((ok, fail) => { image.onload = ok; image.onerror = () => fail(new Error("The image could not be created.")); image.src = url; });
    const canvas = document.createElement("canvas");
    // The on-screen legend is HTML, so write it above the marks.
    const legend = svg.closest(".vx-chart")?.querySelector(".vx-legend"), ink = getComputedStyle(svg.closest(".vx-chart")!).color;
    const keys = Array.from(legend?.querySelectorAll("button") ?? []).map(b => ({ color: getComputedStyle(b.querySelector("i")!).backgroundColor, text: b.textContent ?? "" }));
    const heading = legend ? [legend.querySelector("b")?.textContent, ...Array.from(legend.querySelectorAll(".vx-ramp em"), e => e.textContent)].join("  ") : "";
    const g = canvas.getContext("2d")!, font = '12px "DM Sans", system-ui, sans-serif';
    g.font = font;
    let x = 8, y = 18;
    const spots = [{ color: "", text: heading }, ...keys].filter(k => k.text).map(k => {
      const width = g.measureText(k.text).width + (k.color ? 16 : 0) + 16;
      if (x > 8 && x + width > w) { x = 8; y += 20; }
      const spot = { ...k, x, y }; x += width; return spot;
    });
    const head = spots.length ? y + 12 : 0;
    canvas.width = w * ratio; canvas.height = (h + head) * ratio;
    g.fillStyle = getComputedStyle(svg.closest(".vx-surface") ?? document.body).backgroundColor; g.fillRect(0, 0, canvas.width, canvas.height);
    g.scale(ratio, ratio); g.font = font;
    for (const s of spots) {
      if (s.color) { g.fillStyle = s.color; g.fillRect(s.x, s.y - 9, 10, 10); }
      g.fillStyle = ink; g.fillText(s.text, s.x + (s.color ? 16 : 0), s.y);
    }
    g.drawImage(image, 0, head, w, h);
    const a = document.createElement("a"); a.href = canvas.toDataURL("image/png"); a.download = name; a.click();
  } finally { URL.revokeObjectURL(url); }
}
