/** Turns a query result into panes, axes and marks. Pure, so the arithmetic is testable. */
import { pillKey, type Explore, type Mark, type Pill, type Plan, type Result, type TableCalc, type Value } from "./types";

export const NONE = "\u0000null";
export const keyText = (v: Value) => v === null ? NONE : String(v);
export type MarkRow = { i: number; x: Value; y: Value; x0?: number; y0?: number; color: Value; size: number | null; label: Value; series: string };
export type Axis = { pill: Pill | null; kind: "band" | "linear" | "none"; domain: Value[]; min: number; max: number; ticks: number[]; log: boolean };
export type Pane = { row: number; col: number; xi: number; yi: number; marks: MarkRow[] };
export type Layout = {
  mark: Exclude<Mark, "auto">; cols: Value[][]; rows: Value[][]; colPills: Pill[]; rowPills: Pill[];
  xAxes: Axis[]; yAxes: Axis[]; panes: Pane[]; xDomains: Axis[][]; yDomains: Axis[][];
  hiddenPanes: number; colors: Value[]; colorRange: [number, number] | null; sizeRange: [number, number] | null; stacked: boolean;
};
export const ADDITIVE = new Set(["sum", "count"]);
const finite = (v: Value | undefined): v is number => typeof v === "number" && Number.isFinite(v);

export function compareValues(a: Value, b: Value) {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  return typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true });
}

/** Quick table calculations run along the horizontal order of marks, restarting for every other dimension. */
export function tableCalc(kind: TableCalc, values: Value[], partitions: string[], order: Value[]): Value[] {
  if (kind === "none") return values;
  const out: Value[] = values.map(() => null), groups = new Map<string, number[]>();
  partitions.forEach((p, i) => { const g = groups.get(p); if (g) g.push(i); else groups.set(p, [i]); });
  for (const members of groups.values()) {
    members.sort((a, b) => compareValues(order[a], order[b]));
    const nums = members.map(i => values[i]);
    const total = nums.reduce<number>((n, v) => n + (finite(v) ? v : 0), 0);
    let sum = 0, before: number | null = null;
    const ranked = nums.filter(finite).sort((a, b) => b - a);
    members.forEach((i, k) => {
      const v = nums[k];
      if (!finite(v)) return;
      sum += v;
      if (kind === "running") out[i] = sum;
      else if (kind === "difference") out[i] = before === null ? null : v - before;
      else if (kind === "percent") out[i] = total ? 100 * v / total : null;
      else if (kind === "rank") out[i] = ranked.indexOf(v) + 1;
      else { const near = nums.slice(Math.max(0, k - 4), k + 1).filter(finite); out[i] = near.reduce((a, b) => a + b, 0) / near.length; }
      before = v;
    });
  }
  return out;
}

export function ticks(min: number, max: number, want = 5): number[] {
  if (!(max > min)) return [min];
  const raw = (max - min) / want, power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * power).find(s => s >= raw * .999)!;
  const out: number[] = [];
  for (let k = Math.ceil(min / step - 1e-9); k * step <= max + step * 1e-9; k++) out.push(Number((k * step).toPrecision(12)));
  return out;
}
export function logTicks(min: number, max: number) {
  const out: number[] = [];
  for (let p = Math.floor(Math.log10(min)); p <= Math.ceil(Math.log10(max)); p++) { const v = 10 ** p; if (v >= min * .999 && v <= max * 1.001) out.push(v); }
  return out.length > 1 ? out : [min, max];
}

function numericAxis(pill: Pill, values: Value[], zero: boolean, log: boolean): Axis {
  let min = Infinity, max = -Infinity;
  for (const v of values) if (finite(v) && (!log || v > 0)) { if (v < min) min = v; if (v > max) max = v; }
  if (min > max) { min = log ? .1 : 0; max = 1; }
  if (log) {
    if (min === max) { min /= 2; max *= 2; }
    return { pill, kind: "linear", domain: [], min, max, ticks: logTicks(min, max), log };
  }
  if (zero) { min = Math.min(0, min); max = Math.max(0, max); }
  if (min === max) { const pad = Math.abs(min) * .1 || 1; min -= pad; max += pad; }
  if (pill.role === "measure") {
    const pad = (max - min) * .04;
    if (!(zero && max === 0)) max += pad;
    if (!(zero && min === 0)) min -= pad;
  }
  return { pill, kind: "linear", domain: [], min, max, ticks: ticks(min, max), log };
}

/** Straight-line least squares, for the trend line and its R². */
export function trend(points: [number, number][]) {
  const n = points.length;
  if (n < 3) return null;
  const mx = points.reduce((s, p) => s + p[0], 0) / n, my = points.reduce((s, p) => s + p[1], 0) / n;
  let xx = 0, xy = 0, yy = 0;
  for (const [x, y] of points) { xx += (x - mx) ** 2; xy += (x - mx) * (y - my); yy += (y - my) ** 2; }
  if (!xx) return null;
  const slope = xy / xx;
  return { slope, intercept: my - slope * mx, r2: yy ? xy * xy / (xx * yy) : 1 };
}

export const MAX_PANES = 60;
export function layout(e: Explore, mark: Exclude<Mark, "auto">, p: Plan, r: Result): Layout {
  const n = r.marks;
  const { columns, rows, color, size, label } = e.shelves;
  const discrete = (list: Pill[]) => list.filter(q => !q.continuous), continuous = (list: Pill[]) => list.filter(q => q.continuous);
  const xCont = continuous(columns), yCont = continuous(rows);
  const xDisc = discrete(columns), yDisc = discrete(rows);
  // The innermost discrete pill is the axis when nothing continuous shares its shelf; the rest split the view.
  const xBand = xCont.length ? null : xDisc.pop() ?? null, yBand = yCont.length ? null : yDisc.pop() ?? null;
  const rawOf = (q: Pill): Value[] => {
    const at = p.index.get(pillKey(q));
    return at === undefined ? [] : q.role === "dimension" ? r.dimensions[at].values : r.measures[at];
  };
  const horizontal = xCont.some(q => q.role === "measure") && !yCont.length;
  const along = horizontal ? yBand : xBand ?? xCont.find(q => q.role === "dimension") ?? null;
  const calculated = new Map<string, Value[]>();
  const valuesOf = (q: Pill): Value[] => {
    if (q.role === "dimension" || q.calc === "none") return rawOf(q);
    const id = pillKey(q) + q.calc;
    if (!calculated.has(id)) {
      const others = p.dims.filter(d => !along || pillKey(d) !== pillKey(along)).map(rawOf);
      const parts = Array.from({ length: n }, (_, i) => others.map(o => keyText(o[i])).join("\u0001"));
      const order = along ? rawOf(along) : parts.map((_, i) => i);
      calculated.set(id, tableCalc(q.calc, rawOf(q), parts, order));
    }
    return calculated.get(id)!;
  };

  const firstMeasure = [...yCont, ...xCont, ...color, ...label, ...size].find(q => q.role === "measure");
  function domain(q: Pill): Value[] {
    const values = rawOf(q), found = new Map<string, Value>();
    values.forEach(v => { if (!found.has(keyText(v))) found.set(keyText(v), v); });
    const list = [...found.values()].sort(compareValues);
    if (q.sort === "reverse") list.reverse();
    if ((q.sort === "ascending" || q.sort === "descending") && firstMeasure) {
      const m = valuesOf(firstMeasure), sum = new Map<string, [number, number]>();
      values.forEach((v, i) => { const x = m[i]; if (finite(x)) { const s = sum.get(keyText(v)) ?? [0, 0]; sum.set(keyText(v), [s[0] + x, s[1] + 1]); } });
      const additive = ADDITIVE.has(firstMeasure.agg), sign = q.sort === "ascending" ? 1 : -1;
      const score = (v: Value) => { const s = sum.get(keyText(v)); return s ? additive ? s[0] : s[0] / s[1] : -Infinity * sign; };
      list.sort((a, b) => { const [i, j] = [score(a), score(b)]; return i === j ? 0 : sign * (i < j ? -1 : 1); });
    }
    return list;
  }
  function combos(pills: Pill[]): { list: Value[][]; of: number[] } {
    if (!pills.length) return { list: [[]], of: Array(n).fill(0) };
    const ranks = pills.map(q => new Map(domain(q).map((v, i) => [keyText(v), i])));
    const cols = pills.map(rawOf), found = new Map<string, { rank: number[]; values: Value[] }>();
    const keys = Array.from({ length: n }, (_, i) => cols.map(c => keyText(c[i])).join("\u0001"));
    keys.forEach((k, i) => { if (!found.has(k)) found.set(k, { rank: cols.map((c, j) => ranks[j].get(keyText(c[i]))!), values: cols.map(c => c[i]) }); });
    const list = [...found].sort(([, a], [, b]) => a.rank.reduce((d, v, j) => d || v - b.rank[j], 0));
    const place = new Map(list.map(([k], i) => [k, i]));
    return { list: list.map(([, v]) => v.values), of: keys.map(k => place.get(k)!) };
  }
  const colSplit = combos(xDisc), rowSplit = combos(yDisc);
  const xs = xCont.length ? xCont : [xBand], ys = yCont.length ? yCont : [yBand];

  const colorValues = color[0] ? valuesOf(color[0]) : null;
  const ramp = !!color[0] && color[0].continuous;
  const sizeValues = size[0]?.role === "measure" || size[0]?.continuous ? valuesOf(size[0]) : null;
  const labelValues = label[0] ? valuesOf(label[0]) : null;
  const split = p.dims.filter(d => ![...columns, ...rows].some(q => pillKey(q) === pillKey(d)));
  const splitValues = split.map(rawOf);
  const range = (values: Value[] | null): [number, number] | null => {
    if (!values) return null;
    let lo = Infinity, hi = -Infinity;
    for (const v of values) if (finite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    return lo <= hi ? [lo, hi] : null;
  };
  const valuePill = horizontal ? xCont.find(q => q.role === "measure") : yCont.find(q => q.role === "measure");
  // Only totals add up. Averages and percentiles sit side by side or overlap instead.
  const stacked = e.stack && !e.log && split.length > 0 && (mark === "bar" || mark === "area") && !!valuePill && ADDITIVE.has(valuePill.agg)
    && ["none", "percent", "running"].includes(valuePill.calc);

  const grid = new Map<string, Pane>(), panes: Pane[] = [];
  const colCount = colSplit.list.length * xs.length, rowCount = rowSplit.list.length * ys.length;
  // Trim whole rows or columns of panes so the remaining grid stays complete.
  const showCols = Math.min(colCount, MAX_PANES), showRows = Math.min(rowCount, Math.max(1, Math.floor(MAX_PANES / showCols)));
  for (let row = 0; row < showRows; row++) for (let col = 0; col < showCols; col++) {
    const pane = { row, col, xi: col % xs.length, yi: row % ys.length, marks: [] as MarkRow[] };
    grid.set(`${row}:${col}`, pane); panes.push(pane);
  }
  const xv = xs.map(q => q ? valuesOf(q) : null), yv = ys.map(q => q ? valuesOf(q) : null);
  for (let i = 0; i < n; i++) {
    const series = splitValues.map(v => keyText(v[i])).join("\u0001");
    for (let xi = 0; xi < xs.length; xi++) for (let yi = 0; yi < ys.length; yi++) {
      const pane = grid.get(`${rowSplit.of[i] * ys.length + yi}:${colSplit.of[i] * xs.length + xi}`);
      if (!pane) continue;
      pane.marks.push({ i, x: xv[xi]?.[i] ?? null, y: yv[yi]?.[i] ?? null, color: colorValues?.[i] ?? null,
        size: finite(sizeValues?.[i]) ? sizeValues[i] as number : null, label: labelValues?.[i] ?? null, series });
    }
  }
  const colors = color[0] && !ramp ? domain(color[0]) : [];
  if (stacked) {
    const rank = new Map(colors.map((v, i) => [keyText(v), i]));
    for (const pane of panes) {
      const up = new Map<string, number>(), down = new Map<string, number>();
      const inOrder = [...pane.marks].sort((a, b) => (rank.get(keyText(a.color)) ?? 0) - (rank.get(keyText(b.color)) ?? 0));
      for (const m of inOrder) {
        const at = keyText(horizontal ? m.y : m.x), v = horizontal ? m.x : m.y;
        if (!finite(v)) continue;
        const side = v < 0 ? down : up, base = side.get(at) ?? 0;
        side.set(at, base + v);
        if (horizontal) { m.x0 = base; m.x = base + v; } else { m.y0 = base; m.y = base + v; }
      }
    }
  }
  const needsZero = (q: Pill) => q.role === "measure" && (e.zero || mark === "bar" || mark === "area" && stacked);
  const box = (q: Pill) => mark === "box" && q.role === "measure" ? ["p05", "p95"].flatMap(a => r.measures[p.index.get(`m:${q.field}:${a}`) ?? -1] ?? []) : [];
  const axis = (q: Pill | null, which: "x" | "y", marks: MarkRow[]): Axis => {
    if (!q) return { pill: null, kind: "none", domain: [null], min: 0, max: 1, ticks: [], log: false };
    if (!q.continuous) {
      const present = e.shared_axis ? null : new Set(marks.map(m => keyText(m[which])));
      return { pill: q, kind: "band", domain: domain(q).filter(v => !present || present.has(keyText(v))), min: 0, max: 1, ticks: [], log: false };
    }
    const values = marks.map(m => m[which]);
    for (const m of marks) { const b = which === "x" ? m.x0 : m.y0; if (b !== undefined) values.push(b); }
    if (which === (horizontal ? "x" : "y") && e.reference === "constant" && q.role === "measure") values.push(e.constant);
    // A histogram's last bar needs room for its width.
    const width = q.role === "dimension" && mark === "bar" ? r.dimensions[p.index.get(pillKey(q))!]?.bin : null;
    if (width) for (const m of marks) if (finite(m[which])) values.push((m[which] as number) + width);
    const inside = new Set(marks.map(m => m.i));
    const extremes = box(q);
    if (extremes.length) for (let k = 0; k < extremes.length; k++) if (inside.has(k % n)) values.push(extremes[k]);
    return numericAxis(q, values, needsZero(q), e.log && q.role === "measure" && mark !== "bar" && !stacked);
  };
  const everything = (test: (q: Pane) => boolean) => panes.filter(test).flatMap(q => q.marks);
  const xAxes = xs.map((q, i) => axis(q, "x", everything(z => z.xi === i))), yAxes = ys.map((q, i) => axis(q, "y", everything(z => z.yi === i)));
  // Independent axes are per facet row (y) and per facet column (x), so they stay readable at the edges.
  const xDomains = Array.from({ length: showCols }, (_, c) => [e.shared_axis ? xAxes[c % xs.length] : axis(xs[c % xs.length], "x", everything(z => z.col === c))]);
  const yDomains = Array.from({ length: showRows }, (_, w) => [e.shared_axis ? yAxes[w % ys.length] : axis(ys[w % ys.length], "y", everything(z => z.row === w))]);
  return { mark, cols: colSplit.list, rows: rowSplit.list, colPills: xDisc, rowPills: yDisc, xAxes, yAxes, panes, xDomains, yDomains,
    hiddenPanes: colCount * rowCount - panes.length, colors, colorRange: ramp ? range(colorValues) : null, sizeRange: range(sizeValues), stacked };
}

/** Eight validated hues. A value keeps its hue while filters change; only a value without one takes a free slot. */
export const HUES = 8;
export function assignHues(known: Map<string, number>, values: Value[]) {
  const keys = values.map(keyText);
  const used = new Set(keys.flatMap(k => known.has(k) ? [known.get(k)!] : []));
  // Two present values may have held the same slot at different times.
  const seen = new Set<number>();
  for (const k of keys) { const slot = known.get(k); if (slot === undefined) continue; if (seen.has(slot)) known.delete(k); else seen.add(slot); }
  for (const k of keys) {
    if (known.has(k)) continue;
    let slot = 0;
    while (slot < HUES && used.has(slot)) slot++;
    if (slot === HUES) break;
    known.set(k, slot); used.add(slot);
  }
  return known;
}

export function toCsv(headers: string[], rows: Value[][]) {
  const cell = (v: Value) => v === null ? "" : typeof v === "number" ? String(v)
    : `"${(/^[=+\-@\t\r]/.test(v) ? "'" : "") + v.replaceAll('"', '""')}"`;
  return [headers, ...rows].map(r => r.map(cell).join(",")).join("\r\n");
}
