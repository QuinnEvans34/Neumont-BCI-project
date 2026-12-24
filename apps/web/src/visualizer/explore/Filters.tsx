import { useEffect, useRef, useState } from "react";
import { show, short, usePost } from "./data";
import { AGGS, type Agg, type Calculation, type Field, type Filter, type Kind, type Value } from "./types";

type Domain = { type: Kind; distinct: number; matched: number; nulls: number; rows: number; values: { value: Value; count: number }[];
  min?: number; max?: number; mean?: number; median?: number; histogram?: number[] };
export type Scope = { runs: { kind: string; id: string }[]; gate: number; table: string; calculations: Calculation[] };
export const useDomain = (scope: Scope, field: string, search = "", on = true) =>
  usePost<Domain>("values", on && scope.runs.length ? { ...scope, field, search } : null, search ? 250 : 0);

const TYPES: Record<Filter["type"], string> = { values: "Pick values", range: "Range", text: "Text match", null: "Missing values", top: "Top or bottom" };
export function filterTypes(f: Field): Filter["type"][] {
  if (f.aggregate) return ["range"];
  return f.type === "text" ? ["values", "text", "top", "null"] : f.type === "bool" ? ["values", "null"] : ["range", "values", "top", "null"];
}
export const defaultFilterType = (f: Field): Filter["type"] => f.type === "num" && (f.role === "measure" || f.name === "@elapsed" || f.name.includes("sample") || f.aggregate) ? "range" : "values";

export function summary(f: Filter, fields: Map<string, Field>) {
  const type = fields.get(f.field)?.type ?? "text", not = f.exclude ? "not " : "";
  if (f.type === "values") return !f.values.length ? "All values" : `${f.exclude ? "Excludes" : "Keeps"} ${f.values.slice(0, 3).map(v => show(v, type)).join(", ")}${f.values.length > 3 ? ` and ${f.values.length - 3} more` : ""}`;
  if (f.type === "range") return f.min === null && f.max === null ? "All values" : `${f.agg ? (AGGS.find(([a]) => a === f.agg)?.[1] ?? "Result") + " " : ""}${not}${f.min === null ? "up to" : short(f.min)}${f.min !== null && f.max !== null ? " to " : f.min !== null ? " and up" : " "}${f.max === null ? "" : short(f.max)}`;
  if (f.type === "text") return f.text ? `${f.exclude ? "Not: " : ""}${{ contains: "contains", starts: "starts with", ends: "ends with", equals: "equals" }[f.match]} “${f.text}”` : "All values";
  if (f.type === "null") return f.exclude ? "Has a value" : "Is missing";
  return `${f.bottom ? "Bottom" : "Top"} ${f.n} by ${f.by === "@rows" ? "row count" : `${AGGS.find(([a]) => a === f.by_agg)?.[1].toLowerCase() ?? ""} ${fields.get(f.by)?.label ?? f.by}`}`;
}

export default function FilterCard({ filter: f, fields, scope, shared, onChange, onRemove, onShare }: {
  filter: Filter; fields: Map<string, Field>; scope: Scope; shared: boolean;
  onChange: (patch: Partial<Filter>) => void; onRemove: () => void; onShare: () => void;
}) {
  const field = fields.get(f.field);
  const [open, setOpen] = useState(!f.values.length && f.min === null && f.max === null && !f.text);
  if (!field) return <div className="vx-filter off"><div className="vx-filter-head"><b>{f.field}</b>
    <button className="vx-icon" aria-label={`Remove filter on ${f.field}`} onClick={onRemove}>×</button></div><small>Not in this table, so it has no effect here.</small></div>;
  return <div className={`vx-filter ${f.enabled ? "" : "off"}`}>
    <div className="vx-filter-head">
      <input type="checkbox" aria-label={`Use filter on ${field.label}`} checked={f.enabled} onChange={e => onChange({ enabled: e.target.checked })} />
      <button className="vx-plain" aria-expanded={open} onClick={() => setOpen(!open)}><b>{field.label}</b><small>{summary(f, fields)}</small></button>
      <button className="vx-icon" aria-label={`Remove filter on ${field.label}`} onClick={onRemove}>×</button>
    </div>
    {open && <div className="vx-filter-body">
      <label>Filter by<select value={f.type} onChange={e => onChange({ type: e.target.value as Filter["type"], agg: null, exclude: e.target.value === "null" })}>
        {filterTypes(field).map(t => <option key={t} value={t}>{TYPES[t]}</option>)}</select></label>
      {f.type === "values" && <ValuesEditor f={f} field={field} scope={scope} onChange={onChange} />}
      {f.type === "range" && <RangeEditor f={f} field={field} scope={scope} onChange={onChange} />}
      {f.type === "text" && <><label>Match<select value={f.match} onChange={e => onChange({ match: e.target.value as Filter["match"] })}>
        <option value="contains">Contains</option><option value="starts">Starts with</option><option value="ends">Ends with</option><option value="equals">Equals</option></select></label>
        <label>Text<Typed value={f.text} onCommit={text => onChange({ text })} /></label></>}
      {f.type === "null" && <label>Keep rows where the value<select value={f.exclude ? "has" : "missing"} onChange={e => onChange({ exclude: e.target.value === "has" })}>
        <option value="has">is recorded</option><option value="missing">is missing</option></select></label>}
      {f.type === "top" && <><div className="vx-pair"><label>Keep<select value={f.bottom ? "bottom" : "top"} onChange={e => onChange({ bottom: e.target.value === "bottom" })}><option value="top">Top</option><option value="bottom">Bottom</option></select></label>
        <label>How many<NumberInput value={f.n} min={1} onCommit={v => onChange({ n: Math.min(1000, Math.max(1, Math.round(v ?? 10))) })} /></label></div>
        <label>Ranked by<select value={f.by} onChange={e => onChange({ by: e.target.value, by_agg: fields.get(e.target.value)?.aggregate ? "calc" : e.target.value === "@rows" ? "sum" : f.by_agg === "calc" ? "avg" : f.by_agg })}>
          {[...fields.values()].filter(x => x.role === "measure").map(x => <option key={x.name} value={x.name}>{x.label}</option>)}</select></label>
        {f.by !== "@rows" && f.by_agg !== "calc" && <label>Using<select value={f.by_agg} onChange={e => onChange({ by_agg: e.target.value as Agg })}>{AGGS.map(([a, n]) => <option key={a} value={a}>{n}</option>)}</select></label>}
        <small>Applied after the other row filters.</small></>}
      {["values", "range", "text", "top"].includes(f.type) && <label className="vz-check"><input type="checkbox" checked={f.exclude} onChange={e => onChange({ exclude: e.target.checked })} /> Exclude what matches</label>}
      <label className="vz-check"><input type="checkbox" checked={shared} onChange={onShare} /> Apply to every worksheet</label>
    </div>}
  </div>;
}

function ValuesEditor({ f, field, scope, onChange }: { f: Filter; field: Field; scope: Scope; onChange: (patch: Partial<Filter>) => void }) {
  const [search, setSearch] = useState("");
  const { data, error, loading } = useDomain(scope, f.field, search);
  const chosen = new Set(f.values);
  const listed = data?.values.map(v => v.value) ?? [];
  const toggle = (v: Value) => onChange({ values: chosen.has(v) ? f.values.filter(x => x !== v) : [...f.values, v] });
  return <>
    {(search || (data?.distinct ?? 0) > 8) && <input type="search" aria-label={`Search ${field.label} values`} placeholder="Search values" value={search} onChange={e => setSearch(e.target.value)} />}
    <div className="vx-row"><button className="vx-link" onClick={() => onChange({ values: [...new Set([...f.values, ...listed])].slice(0, 5000) })}>Select listed</button>
      <button className="vx-link" onClick={() => onChange({ values: [] })}>Clear</button></div>
    {error && <small role="alert">{error}</small>}
    <div className="vx-values" aria-busy={loading}>{data?.values.map(v => <label key={String(v.value)}><input type="checkbox" checked={chosen.has(v.value)} onChange={() => toggle(v.value)} />
      <span title={show(v.value, data.type)}>{show(v.value, data.type)}</span><small>{v.count.toLocaleString()}</small></label>)}</div>
    {data && data.matched > data.values.length && <small>First {data.values.length} of {data.matched.toLocaleString()} values. Search to find others.</small>}
    {!f.values.length && <small>Nothing ticked keeps every value.</small>}
  </>;
}

function RangeEditor({ f, field, scope, onChange }: { f: Filter; field: Field; scope: Scope; onChange: (patch: Partial<Filter>) => void }) {
  const { data, error } = useDomain(scope, f.field, "", !field.aggregate);
  const lo = data?.min ?? 0, hi = data?.max ?? 1, peak = Math.max(1, ...(data?.histogram ?? []));
  const byRow = !f.agg && data?.min !== undefined;
  return <>
    <label>Compare<select value={f.agg ?? ""} onChange={e => onChange({ agg: (e.target.value || null) as Agg | null, min: null, max: null, below_max: false })}>
      {field.aggregate ? <option value="calc">Each mark’s result</option> : <><option value="">Each row’s value</option>{AGGS.map(([a, n]) => <option key={a} value={a}>{n} of each mark</option>)}</>}</select></label>
    {error && <small role="alert">{error}</small>}
    {byRow && <><div className="vx-spark" aria-hidden="true">{data!.histogram?.map((c, i) => { const at = lo + (i + .5) / 24 * (hi - lo);
      return <i key={i} className={(f.min === null || at >= f.min) && (f.max === null || at <= f.max) ? "in" : ""} style={{ height: `${Math.max(c ? 4 : 0, c / peak * 100)}%` }} />; })}</div>
      {hi > lo && <><Slide label={`Lowest ${field.label}`} min={lo} max={hi} value={f.min ?? lo} onCommit={v => onChange({ min: v <= lo ? null : Math.min(v, f.max ?? hi) })} />
        <Slide label={`Highest ${field.label}`} min={lo} max={hi} value={f.max ?? hi} onCommit={v => onChange({ max: v >= hi ? null : Math.max(v, f.min ?? lo), below_max: false })} /></>}</>}
    <div className="vx-pair"><label>From<NumberInput value={f.min} placeholder={byRow ? short(lo) : "Any"} onCommit={min => onChange({ min })} /></label>
      <label>To<NumberInput value={f.max} placeholder={byRow ? short(hi) : "Any"} onCommit={max => onChange({ max, below_max: false })} /></label></div>
    <label className="vz-check"><input type="checkbox" checked={f.keep_null} onChange={e => onChange({ keep_null: e.target.checked })} /> Keep missing values{data?.nulls ? ` (${data.nulls.toLocaleString()})` : ""}</label>
  </>;
}

/** Local while typing or dragging, committed when the person pauses or leaves. */
function Slide({ label, min, max, value, onCommit }: { label: string; min: number; max: number; value: number; onCommit: (v: number) => void }) {
  const [local, setLocal] = useState<number | null>(null), timer = useRef(0);
  useEffect(() => setLocal(null), [value]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return <input type="range" aria-label={label} min={min} max={max} step={(max - min) / 500} value={local ?? value} onChange={e => {
    const v = Number(e.target.value); setLocal(v); clearTimeout(timer.current);
    timer.current = window.setTimeout(() => onCommit(Math.abs(v - min) < (max - min) / 900 ? min : Math.abs(max - v) < (max - min) / 900 ? max : Number(v.toPrecision(6))), 220);
  }} />;
}
export function NumberInput({ value, onCommit, placeholder, min }: { value: number | null; onCommit: (v: number | null) => void; placeholder?: string; min?: number }) {
  const [text, setText] = useState(value === null ? "" : String(value));
  useEffect(() => setText(value === null ? "" : String(value)), [value]);
  const commit = () => { const v = text.trim() === "" ? null : Number(text); if (v === null || Number.isFinite(v)) { if (v !== value) onCommit(v); } else setText(value === null ? "" : String(value)); };
  return <input type="number" step="any" min={min} value={text} placeholder={placeholder} onChange={e => setText(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === "Enter") commit(); }} />;
}
function Typed({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [text, setText] = useState(value), timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  return <input type="text" maxLength={200} value={text} onChange={e => { const v = e.target.value; setText(v); clearTimeout(timer.current); timer.current = window.setTimeout(() => onCommit(v), 300); }} />;
}
