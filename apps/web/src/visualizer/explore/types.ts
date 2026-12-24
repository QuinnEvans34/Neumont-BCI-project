/** Worksheet model: fields, pills on shelves, filters, and the query they describe. No React here. */
export type Kind = "num" | "text" | "bool";
export type Value = string | number | null;
export type Field = {
  name: string; label: string; unit: string; description: string; type: Kind;
  role: "dimension" | "measure"; group: string; aggregate?: boolean; error?: string | null;
};
export type TableInfo = { name: string; label: string; rows: number; runs: number; fields: Field[] };
export type Agg = "sum" | "avg" | "median" | "count" | "countd" | "min" | "max" | "stdev" | "var" | "p05" | "p25" | "p75" | "p95" | "calc";
export type TableCalc = "none" | "running" | "difference" | "percent" | "moving" | "rank";
export type Pill = {
  id: string; field: string; role: "dimension" | "measure"; agg: Agg; continuous: boolean;
  bin: "auto" | "histogram" | number | null; calc: TableCalc;
  sort: "natural" | "reverse" | "ascending" | "descending";
};
export const SHELVES = ["columns", "rows", "color", "size", "label", "detail", "tooltip"] as const;
export type Shelf = typeof SHELVES[number];
export type Mark = "auto" | "bar" | "line" | "area" | "circle" | "heat" | "text" | "box";
export type Filter = {
  id: string; field: string; type: "values" | "range" | "text" | "null" | "top";
  values: Value[]; exclude: boolean; min: number | null; max: number | null; below_max: boolean; keep_null: boolean;
  match: "contains" | "starts" | "ends" | "equals"; text: string; agg: Agg | null;
  n: number; by: string; by_agg: Agg; bottom: boolean; enabled: boolean;
};
export type Calculation = { name: string; formula: string };
export type Explore = {
  table: string; shelves: Record<Shelf, Pill[]>; mark: Mark; filters: Filter[];
  aggregate: boolean; stack: boolean; labels: boolean; zero: boolean; log: boolean;
  reference: "none" | "average" | "median" | "constant"; constant: number; trend: boolean; shared_axis: boolean; view: "chart" | "table" | "rows";
};
export type Result = {
  dimensions: { values: Value[]; bin: number | null; type: Kind }[]; measures: Value[][];
  marks: number; total_marks: number; sampled: boolean; source_rows: number; matched_rows: number;
  runs: string[]; run_order: string[];  // runs holding this table, and every selected run in chip order
};

export const AGGS: [Agg, string][] = [["sum", "Sum"], ["avg", "Average"], ["median", "Median"], ["count", "Count"], ["countd", "Count distinct"],
  ["min", "Minimum"], ["max", "Maximum"], ["stdev", "Standard deviation"], ["var", "Variance"], ["p05", "5th percentile"], ["p25", "25th percentile"],
  ["p75", "75th percentile"], ["p95", "95th percentile"]];
export const TABLE_CALCS: [TableCalc, string][] = [["none", "None"], ["running", "Running total"], ["difference", "Difference from previous"],
  ["percent", "Percent of total"], ["moving", "Moving average (5)"], ["rank", "Rank (high to low)"]];
export const MARKS: [Mark, string][] = [["auto", "Automatic"], ["bar", "Bar"], ["line", "Line"], ["area", "Area"], ["circle", "Circle"],
  ["heat", "Heatmap"], ["text", "Text"], ["box", "Box plot"]];
export const SHELF_NAMES: Record<Shelf, string> = { columns: "Columns", rows: "Rows", color: "Color", size: "Size", label: "Label", detail: "Detail", tooltip: "Tooltip" };

let last = 0;
export const newId = () => `${Date.now().toString(36)}-${(last++).toString(36)}`;
const emptyShelves = (): Explore["shelves"] => ({ columns: [], rows: [], color: [], size: [], label: [], detail: [], tooltip: [] });
export const emptyExplore = (table = ""): Explore => ({ table, shelves: emptyShelves(), mark: "auto", filters: [], aggregate: true, stack: true,
  labels: false, zero: true, log: false, reference: "none", constant: 0, trend: false, shared_axis: true, view: "chart" });

export function defaultAgg(field: Field): Agg {
  if (field.aggregate) return "calc";
  return field.type === "text" ? "countd" : field.name === "@rows" ? "sum" : "avg";
}
export function makePill(field: Field, role = field.role, extra: Partial<Pill> = {}): Pill {
  const continuous = role === "measure" || field.name === "@elapsed" || field.name === "sample_index";
  return { id: newId(), field: field.name, role: field.aggregate ? "measure" : role, agg: defaultAgg(field), continuous,
    bin: role === "dimension" && continuous ? "auto" : null, calc: "none", sort: "natural", ...extra };
}
/** Single-value shelves replace their pill; the axis, detail and tooltip shelves collect. */
export const collects = (shelf: Shelf) => ["columns", "rows", "detail", "tooltip"].includes(shelf);
export function place(shelves: Explore["shelves"], shelf: Shelf, pill: Pill, at?: number): Explore["shelves"] {
  const next = Object.fromEntries(SHELVES.map(s => [s, shelves[s].filter(p => p.id !== pill.id)])) as Explore["shelves"];
  if (!collects(shelf)) next[shelf] = [pill];
  else next[shelf].splice(at ?? next[shelf].length, 0, pill);
  return next;
}
/** Where a clicked field goes: measures on rows, the first dimension across, later ones on color then detail. */
export function smartShelf(explore: Explore, field: Field): Shelf {
  const { shelves } = explore;
  if (field.role === "measure") return "rows";
  if (!shelves.columns.length) return "columns";
  if (!shelves.color.length && field.name !== "@elapsed") return "color";
  return "columns";
}
export const newFilter = (field: string, patch: Partial<Filter> = {}): Filter => ({ id: newId(), field, type: "values", values: [], exclude: false,
  min: null, max: null, below_max: false, keep_null: false, match: "contains", text: "", agg: null, n: 10, by: "@rows", by_agg: "sum", bottom: false, enabled: true, ...patch });

export const pillKey = (p: Pill) => p.role === "dimension" ? `d:${p.field}:${p.bin ?? ""}` : `m:${p.field}:${p.agg}`;
export const allPills = (e: Explore) => SHELVES.flatMap(s => e.shelves[s]);

/** An empty values filter keeps everything until something is ticked. */
export const activeFilters = (filters: Filter[], known: (name: string) => boolean) => filters.filter(f => f.enabled && known(f.field)
  && !(f.type === "values" && !f.values.length) && !(f.type === "text" && !f.text)
  && !(f.type === "range" && f.min === null && f.max === null)
  && !(f.type === "top" && !known(f.by)));
export const wireFilter = ({ id: _id, enabled: _enabled, ...rest }: Filter) => rest;

export const BOX: Agg[] = ["p05", "p25", "median", "p75", "p95"];
export type Plan = { dimensions: { field: string; bin: Pill["bin"] }[]; measures: { field: string; agg: Agg }[]; dims: Pill[]; index: Map<string, number> };
/** The distinct group-by keys and aggregates a worksheet needs, with where each pill's values land. */
export function plan(e: Explore, mark: Mark): Plan {
  const dims: Pill[] = [], measures: Plan["measures"] = [], index = new Map<string, number>();
  for (const pill of allPills(e)) {
    const key = pillKey(pill);
    if (index.has(key)) continue;
    if (pill.role === "dimension") { index.set(key, dims.length); dims.push(pill); }
    else { index.set(key, measures.length); measures.push({ field: pill.field, agg: pill.agg }); }
  }
  if (mark === "box") for (const pill of [...e.shelves.columns, ...e.shelves.rows]) if (pill.role === "measure" && pill.agg !== "calc")
    for (const agg of BOX) {
      const key = `m:${pill.field}:${agg}`;
      if (!index.has(key)) { index.set(key, measures.length); measures.push({ field: pill.field, agg }); }
    }
  return { dimensions: dims.map(d => ({ field: d.field, bin: d.bin })), measures, dims, index };
}

/** What "Automatic" draws, from which kinds of pill are on the axes. */
export function resolveMark(e: Explore): Exclude<Mark, "auto"> {
  if (e.mark !== "auto") return e.mark;
  const { columns, rows } = e.shelves;
  const x = columns.filter(p => p.continuous), y = rows.filter(p => p.continuous);
  if (!x.length && !y.length) return e.shelves.color[0]?.role === "measure" ? "heat" : "text";
  if (!e.aggregate) return "circle";
  const time = [...x, ...y].find(p => p.role === "dimension");
  if (time && x.length && y.length) return time.bin === "histogram" ? "bar" : "line";
  if (x.length && y.length) return "circle";
  return "bar";
}

/** Presets that arrange fields already in use, or sensible ones from the table. */
export type Preset = "line" | "bars" | "stacked" | "scatter" | "heatmap" | "histogram" | "box" | "text";
export const PRESETS: { key: Preset; label: string; needs: string }[] = [
  { key: "line", label: "Line over time", needs: "Elapsed time and a measure" }, { key: "bars", label: "Bars", needs: "A category and a measure" },
  { key: "stacked", label: "Stacked bars", needs: "Two categories and a measure" }, { key: "scatter", label: "Scatter", needs: "Two measures" },
  { key: "heatmap", label: "Heatmap", needs: "Two categories and a measure" }, { key: "histogram", label: "Histogram", needs: "One measure" },
  { key: "box", label: "Box plot", needs: "A category and a measure" }, { key: "text", label: "Text table", needs: "A category and a measure" },
];
export function preset(e: Explore, key: Preset, fields: Field[]): Partial<Explore> | null {
  const by = new Map(fields.map(f => [f.name, f]));
  const used = allPills(e);
  const measures = used.filter(p => p.role === "measure" && by.has(p.field));
  const cats = used.filter(p => p.role === "dimension" && !p.continuous && by.has(p.field));
  const seen = new Set(used.map(p => p.field));
  for (const f of fields) if (f.role === "measure" && f.name !== "@rows" && !seen.has(f.name) && !f.error && !/_(wall|mono)_s$|browser_ms$|timestamp/.test(f.name)) measures.push(makePill(f));
  if (!measures.length && by.has("@rows")) measures.push(makePill(by.get("@rows")!));
  for (const name of ["channel", "type", "@run", "game", "reason"]) if (by.has(name) && !cats.some(c => c.field === name)) cats.push(makePill(by.get(name)!, "dimension"));
  const [m, n] = measures.filter((p, i, all) => all.findIndex(q => q.field === p.field) === i);
  const [a, b] = cats.filter((p, i, all) => all.findIndex(q => q.field === p.field) === i);
  const at = (patch: Partial<Explore["shelves"]>, more: Partial<Explore> = {}) => ({ shelves: { ...emptyShelves(), ...patch }, mark: "auto" as Mark, aggregate: true, ...more });
  if (!m) return null;
  const plain = { ...m, calc: "none" as const };
  if (key === "line") return by.has("@elapsed") ? at({ columns: [makePill(by.get("@elapsed")!)], rows: [plain], color: a ? [a] : [] }, { mark: "line" }) : null;
  const window = by.get("window_id") ?? by.get("window");
  if (key === "scatter") return n ? at({ columns: [plain], rows: [{ ...n, calc: "none" }], color: a ? [a] : [], detail: window ? [makePill(window, "dimension"), ...(by.has("@run") ? [makePill(by.get("@run")!)] : [])] : b ? [b] : [] }, { mark: "circle" }) : null;
  if (key === "histogram") {
    const f = by.get(m.field)!;
    if (f.aggregate || f.type === "text" || f.name === "@rows") return null;
    return at({ columns: [makePill(f, "dimension", { continuous: true, bin: "histogram" })], rows: [makePill(by.get("@rows")!)] }, { mark: "bar" });
  }
  if (!a) return null;
  if (key === "bars") return at({ columns: [a], rows: [plain] }, { mark: "bar" });
  if (key === "box") return m.agg === "calc" ? null : at({ columns: [a], rows: [{ ...plain, agg: "median" }] }, { mark: "box" });
  if (key === "text") return at({ rows: [a], columns: b ? [b] : [], label: [plain] }, { mark: "text" });
  if (!b) return null;
  if (key === "stacked") return at({ columns: [a], rows: [by.has("@rows") && !["sum", "count"].includes(m.agg) ? makePill(by.get("@rows")!) : plain], color: [b] }, { mark: "bar", stack: true });
  return at({ columns: [a], rows: [b], color: [plain] }, { mark: "heat" });
}

/** Read a saved worksheet defensively: anything malformed falls back to its default. */
export function reviveExplore(saved: unknown): Explore {
  const base = emptyExplore();
  if (!saved || typeof saved !== "object") return base;
  const s = saved as Partial<Explore>;
  const out = { ...base } as Record<string, unknown>;
  for (const [k, v] of Object.entries(base)) if (typeof (s as Record<string, unknown>)[k] === typeof v && v !== null && typeof v !== "object") out[k] = (s as Record<string, unknown>)[k];
  const pill = (p: Pill) => p && typeof p.field === "string" && (p.role === "dimension" || p.role === "measure") && (p.agg === "calc" || AGGS.some(([a]) => a === p.agg));
  out.shelves = Object.fromEntries(SHELVES.map(k => [k, Array.isArray(s.shelves?.[k]) ? s.shelves[k].filter(pill).map(p => ({ ...{ bin: null, calc: "none", sort: "natural", continuous: p.role === "measure" }, ...p, id: newId() })) : []]));
  out.filters = reviveFilters(s.filters);
  return out as Explore;
}
export const reviveFilters = (saved: unknown): Filter[] => Array.isArray(saved)
  ? saved.filter(f => f && typeof f.field === "string" && ["values", "range", "text", "null", "top"].includes(f.type) && (f.values === undefined || Array.isArray(f.values))).map(f => ({ ...newFilter(f.field), ...f, id: newId() })) : [];
