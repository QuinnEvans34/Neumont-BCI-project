import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import type { Run } from "../model";
import Chart, { downloadPng } from "./Chart";
import FilterCard, { NumberInput, defaultFilterType, useDomain, type Scope } from "./Filters";
import Menu from "./Menu";
import { pillName, post, refs, short, show, usePost } from "./data";
import { toCsv } from "./layout";
import { AGGS, MARKS, PRESETS, SHELF_NAMES, TABLE_CALCS, activeFilters, allPills, collects, emptyExplore, makePill, newFilter, place, plan, preset, resolveMark,
  smartShelf, wireFilter, SHELVES, type Agg, type Calculation, type Explore, type Field, type Filter, type Kind, type Mark, type Pill, type Result, type Shelf, type TableInfo, type Value } from "./types";
import "./explore.css";

export type CheckedCalc = { name: string; type: Kind; aggregate: boolean; error: string | null };
export type Shared = { calculations: Calculation[]; filters: Filter[] };
type Common = { runs: Run[]; gate: number; explore: Explore; shared: Shared; tables: TableInfo[]; onShared: (patch: Partial<Shared>) => void };
type Choice = { pill: Pill; value: Value; bin: number | null }[];

/** Start with something worth looking at: a feature over time, or bars when there is no clock. */
export function starter(tables: TableInfo[], name?: string): Explore {
  const order = ["signal_windows", "band_power", "metrics", "input_frames", "events", "eeg", "runs"];
  const table = tables.find(t => t.name === name) ?? order.map(n => tables.find(t => t.name === n)).find(Boolean) ?? tables[0];
  if (!table) return emptyExplore();
  const base = emptyExplore(table.name), by = new Map(table.fields.map(f => [f.name, f]));
  const measure = ["relative_alpha", "alpha", "score", "centered_uv", "ch1_uv"].find(n => by.has(n));
  if (measure && by.has("@elapsed")) {
    const shelves = { ...base.shelves, columns: [makePill(by.get("@elapsed")!)], rows: [...(by.has("channel") && table.runs > 1 ? [makePill(by.get("@run")!)] : []), makePill(by.get(measure)!)], color: [makePill(by.get(by.has("channel") ? "channel" : "@run")!, "dimension")] };
    // Raw channels sit on a large electrode offset, so a zero baseline would flatten them.
    return { ...base, shelves, zero: measure !== "ch1_uv" };
  }
  return { ...base, ...(preset(base, "bars", table.fields) ?? {}) };
}

export function useSheet({ runs, gate, explore, shared, tables }: Omit<Common, "onShared">) {
  const table = tables.find(t => t.name === explore.table);
  const scope: Scope = useMemo(() => ({ runs: refs(runs), gate, table: explore.table, calculations: shared.calculations }), [runs, gate, explore.table, shared.calculations]);
  const checked = usePost<CheckedCalc[]>("calculations", table && shared.calculations.length ? scope : null);
  const calcs = shared.calculations.map(c => checked.data?.find(x => x.name === c.name));
  // A formula that does not fit this table is left out of queries instead of failing the chart.
  const good = shared.calculations.filter((_, i) => calcs[i] && !calcs[i]!.error);
  const list = useMemo(() => [...(table?.fields ?? []), ...shared.calculations.map((c, i): Field => ({ name: c.name, label: c.name, unit: "", description: c.formula, group: "Calculated",
    type: calcs[i]?.type ?? "num", role: calcs[i]?.type === "num" || !calcs[i] ? "measure" : "dimension", aggregate: calcs[i]?.aggregate, error: calcs[i]?.error }))],
  [table, shared.calculations, checked.data]);
  const fields = useMemo(() => new Map(list.map(f => [f.name, f])), [list]);
  const usable = (name: string) => fields.has(name) && !fields.get(name)!.error && (fields.get(name)!.group !== "Calculated" || good.some(c => c.name === name));
  const key = JSON.stringify(good.map(c => c.name));
  const clean = useMemo((): Explore => {
    const keep = (p: Pill) => usable(p.field) && (explore.aggregate || !fields.get(p.field)?.aggregate);
    // Unaggregated marks plot stored values, so averages, table calculations and bins do not apply.
    const row = (p: Pill): Pill => explore.aggregate ? p : { ...p, calc: "none", bin: null };
    return { ...explore, shelves: Object.fromEntries(SHELVES.map(s => [s, explore.shelves[s].filter(keep).map(row)])) as Explore["shelves"] };
  }, [explore, fields, key]);
  const mark = resolveMark(clean), layoutPlan = useMemo(() => plan(clean, clean.aggregate ? mark : "circle"), [clean, mark]);
  const filters = activeFilters([...shared.filters, ...explore.filters], usable).filter(f => explore.aggregate || !f.agg);
  const wire = { ...scope, calculations: good };
  const waiting = shared.calculations.length > 0 && !checked.data && !checked.error;
  const empty = !layoutPlan.dimensions.length && !layoutPlan.measures.length;
  const body = table && runs.length && !empty && !waiting ? { ...wire, filters: filters.map(wireFilter), dimensions: layoutPlan.dimensions, measures: layoutPlan.measures, aggregate: explore.aggregate } : null;
  const query = usePost<Result>("query", body);
  // Draw a result only with the shelves that asked for it.
  const asked = JSON.stringify(body), shown = useRef<{ result: Result; plan: typeof layoutPlan; explore: Explore; mark: Exclude<Mark, "auto"> } | null>(null);
  const fits = query.data && !query.loading && !query.error && query.data.dimensions.length === layoutPlan.dimensions.length && query.data.measures.length === layoutPlan.measures.length;
  if (!asked || asked === "null") shown.current = null;
  else if (fits) shown.current = { result: query.data!, plan: layoutPlan, explore: clean, mark: mark === "box" && !explore.aggregate ? "circle" : mark };
  const frame = useStable(shown.current);
  return { table, scope: wire, list, fields, filters, drawn: frame, loading: query.loading, error: query.error || checked.error, empty };
}
/** Hold one object while its parts are unchanged, so the chart does not lay itself out again. */
function useStable<T extends object>(next: T | null): T | null {
  const held = useRef(next);
  if (!next || !held.current || Object.keys(next).some(k => (held.current as Record<string, unknown>)[k] !== (next as Record<string, unknown>)[k])) held.current = next;
  return held.current;
}

export function choiceFilters(choice: Choice[number], exclude: boolean): Filter {
  const { pill, value, bin } = choice;
  return bin && typeof value === "number" ? newFilter(pill.field, { type: "range", min: value, max: Number((value + bin).toPrecision(12)), below_max: true, exclude })
    : newFilter(pill.field, { values: [value], exclude });
}
/** Keep narrows an existing filter to the value; exclude adds to an existing exclusion. */
export function addChoice(filters: Filter[], choice: Choice[number], exclude: boolean): Filter[] {
  const next = choiceFilters(choice, exclude);
  const same = filters.findIndex(f => f.field === next.field && f.type === next.type && f.exclude === exclude && f.enabled && next.type === "values");
  if (same < 0) return [...filters, next];
  return filters.map((f, i) => i === same ? { ...f, values: exclude ? [...new Set([...f.values, ...next.values])] : next.values } : f);
}

export function SelectionBar({ choice, fields, onApply, onClose, onRows }: { choice: Choice; fields: Map<string, Field>; onApply: (c: Choice[number], exclude: boolean) => void; onClose: () => void; onRows?: () => void }) {
  return <div className="vx-selection" role="group" aria-label="Selected mark">
    {choice.map((c, i) => { const type = fields.get(c.pill.field)?.type ?? "text"; return <span key={i}><b>{pillName(c.pill, fields.get(c.pill.field))}: {c.bin && typeof c.value === "number" ? `${short(c.value)} to ${short(c.value + c.bin)}` : show(c.value, type)}</b>
      <button className="secondary" onClick={() => onApply(c, false)}>Keep only</button><button className="secondary" onClick={() => onApply(c, true)}>Exclude</button></span>; })}
    {!choice.length && <span>This mark covers every matching row. Add a dimension to split it.</span>}
    {onRows && <button className="secondary" onClick={onRows}>View rows</button>}
    <button className="vx-icon" aria-label="Clear selection" onClick={onClose}>×</button>
  </div>;
}

const icon = (f: Field) => <i className={`vx-type ${f.role}`} aria-hidden="true">{f.group === "Calculated" ? "=" : f.type === "text" ? "Abc" : f.type === "bool" ? "T|F" : "#"}</i>;
type Drag = { field?: string; pill?: string };
const MIME = "application/x-bci-field";
const drag = (e: DragEvent, d: Drag) => { e.dataTransfer.setData(MIME, JSON.stringify(d)); e.dataTransfer.effectAllowed = "move"; };
const dropped = (e: DragEvent): Drag | null => { try { return JSON.parse(e.dataTransfer.getData(MIME)); } catch { return null; } };
const accepts = (e: DragEvent) => { if (e.dataTransfer.types.includes(MIME)) { e.preventDefault(); e.currentTarget.classList.add("over"); } };
const leave = (e: DragEvent) => e.currentTarget.classList.remove("over");

export default function Explorer({ onChange, name, listing, ...common }: Common & { onChange: (patch: Partial<Explore>) => void; name: string; listing: boolean }) {
  const { explore, shared, tables, onShared, runs } = common;
  const sheet = useSheet(common);
  const { table, fields, list, drawn, scope } = sheet;
  const [choice, setChoice] = useState<Choice | null>(null);
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<{ index: number; name: string; formula: string } | null>(null);
  const [note, setNote] = useState("");
  const svg = useRef<SVGSVGElement>(null);
  useEffect(() => setChoice(null), [explore, runs]);

  const set = (shelves: Explore["shelves"], more: Partial<Explore> = {}) => onChange({ shelves, ...more });
  const add = (shelf: Shelf, pill: Pill, at?: number) => set(place(explore.shelves, shelf, pill, at));
  const change = (id: string, patch: Partial<Pill>) => set(Object.fromEntries(SHELVES.map(s => [s, explore.shelves[s].map(p => p.id === id ? { ...p, ...patch } : p)])) as Explore["shelves"]);
  const remove = (id: string) => set(Object.fromEntries(SHELVES.map(s => [s, explore.shelves[s].filter(p => p.id !== id)])) as Explore["shelves"]);
  const addFilter = (f: Field, patch: Partial<Filter> = {}) => onChange({ filters: [...explore.filters, newFilter(f.name, { type: defaultFilterType(f), agg: f.aggregate ? "calc" : null, ...patch })] });
  function drop(e: DragEvent, shelf: Shelf | "filters" | "data", at?: number) {
    leave(e); e.preventDefault(); e.stopPropagation();
    const d = dropped(e);
    if (!d) return;
    const pill = allPills(explore).find(p => p.id === d.pill), field = fields.get(d.field ?? pill?.field ?? "");
    if (shelf === "data") { if (pill) remove(pill.id); return; }
    if (!field || field.error) return;
    if (shelf === "filters") { addFilter(field); return; }
    const from = pill && explore.shelves[shelf].findIndex(p => p.id === pill.id);
    add(shelf, pill ?? makePill(field), at !== undefined && from !== undefined && from >= 0 && from < at ? at - 1 : at);
  }
  function chooseTable(next: string) {
    const target = tables.find(t => t.name === next)!, has = (n: string) => target.fields.some(f => f.name === n) || shared.calculations.some(c => c.name === n);
    const kept = Object.fromEntries(SHELVES.map(s => [s, explore.shelves[s].filter(p => has(p.field))])) as Explore["shelves"];
    const lost = allPills(explore).length - Object.values(kept).flat().length;
    const useful = kept.columns.length + kept.rows.length > 1 && Object.values(kept).flat().some(p => p.role === "measure");
    onChange(useful ? { table: next, shelves: kept } : { ...starter(tables, next), filters: explore.filters });
    setNote(useful && lost ? `${lost} field${lost > 1 ? "s are" : " is"} not in ${target.label} and left the shelves.` : "");
  }
  function show_me(key: typeof PRESETS[number]["key"]) {
    const next = preset(explore, key, list.filter(f => !f.error));
    if (next) { onChange({ ...next, view: "chart" }); setNote(""); }
  }
  const sortBy = (dir: Pill["sort"]) => {
    const { columns, rows } = explore.shelves;
    const target = [...columns].reverse().find(p => !p.continuous) ?? [...rows].reverse().find(p => !p.continuous);
    if (target) change(target.id, { sort: target.sort === dir ? "natural" : dir });
  };
  const canSort = [...explore.shelves.columns, ...explore.shelves.rows].some(p => !p.continuous);

  const shownFields = list.filter(f => `${f.label} ${f.name} ${f.description}`.toLowerCase().includes(search.toLowerCase()));
  const missing = allPills(explore).filter(p => !fields.has(p.field));
  const slug = name.replace(/[^\w-]+/g, "-").toLowerCase() || "worksheet";
  const csv = (text: string, suffix: string) => { const url = URL.createObjectURL(new Blob(["\ufeff" + text], { type: "text/csv;charset=utf-8" })); const a = document.createElement("a"); a.href = url; a.download = `${slug}-${suffix}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
  const summaryTable = () => drawn && { heads: [...drawn.plan.dims.map(p => pillName(p, fields.get(p.field))), ...drawn.plan.measures.map(m => pillName({ ...makePill(fields.get(m.field)!), role: "measure", agg: m.agg }, fields.get(m.field)))],
    rows: Array.from({ length: drawn.result.marks }, (_, i) => [...drawn.result.dimensions.map(d => d.values[i]), ...drawn.result.measures.map(m => m[i])]) };

  const pillView = (p: Pill, shelf: Shelf, at: number) => {
    const f = fields.get(p.field), bad = !f || !!f.error;
    return <span key={p.id} className={`vx-pill ${p.continuous ? "measure" : "dimension"} ${bad ? "bad" : ""}`} draggable onDragStart={e => drag(e, { pill: p.id })}
      onDragOver={accepts} onDragLeave={leave} onDrop={e => drop(e, shelf, at)}>
      <Menu label={`Options for ${pillName(p, f)}`} title={f?.error ?? f?.description ?? "This field is not in the chosen table"} text={<>{pillName(p, f)}{p.sort !== "natural" && !p.continuous ? " ↕" : ""} <span aria-hidden="true">▾</span></>}>{close =>
        <PillMenu pill={p} field={f} shelf={shelf} explore={explore} onPatch={patch => change(p.id, patch)} onMove={s => { add(s, p); close(); }} onRemove={() => { remove(p.id); close(); }}
          onFilter={() => { if (f) addFilter(f, p.role === "measure" && explore.aggregate ? { type: "range", agg: p.agg } : {}); close(); }} />}</Menu>
      <button className="vx-icon" aria-label={`Remove ${pillName(p, f)} from ${SHELF_NAMES[shelf]}`} onClick={() => remove(p.id)}>×</button>
    </span>;
  };
  const shelfView = (shelf: Shelf) => <div key={shelf} className={`vx-shelf ${shelf}`} onDragOver={accepts} onDragLeave={leave} onDrop={e => drop(e, shelf)}>
    <span className="vx-shelf-name">{SHELF_NAMES[shelf]}</span>
    <div>{explore.shelves[shelf].map((p, i) => pillView(p, shelf, i))}
      {(collects(shelf) || !explore.shelves[shelf].length) && <Menu label={`Add a field to ${SHELF_NAMES[shelf]}`} className="vx-add" text="+">{close =>
        <FieldPicker fields={list} onPick={f => { add(shelf, makePill(f)); close(); }} />}</Menu>}</div>
  </div>;

  if (!table) return <div className="vz-empty"><h3>{listing ? "Reading fields…" : tables.length ? "This worksheet’s table is not in the selected runs" : "No tables to show"}</h3>
    {!listing && tables.length > 0 && <><p>It uses “{explore.table}”. Add a run that has it, or start from a table that is available.</p><button onClick={() => onChange(starter(tables))}>Use {tables.find(t => t.name === starter(tables).table)?.label}</button></>}</div>;

  return <div className="vx">
    <aside className="vx-data" aria-label="Fields" onDragOver={accepts} onDragLeave={leave} onDrop={e => drop(e, "data")}>
      <label>Table<select value={table.name} onChange={e => chooseTable(e.target.value)}>{tables.map(t => <option key={t.name} value={t.name}>{t.label} ({t.rows.toLocaleString()} rows)</option>)}</select></label>
      {table.runs < runs.length && <small>{table.runs} of {runs.length} selected runs have this table.</small>}
      <input type="search" aria-label="Search fields" placeholder={`Search ${list.length} fields`} value={search} onChange={e => setSearch(e.target.value)} />
      <div className="vx-fields">{(["dimension", "measure"] as const).map(role => { const some = shownFields.filter(f => f.role === role); return some.length > 0 && <section key={role}><h4>{role === "dimension" ? "Dimensions" : "Measures"} <small>{some.length}</small></h4>
        {some.map(f => <div key={f.name} className="vx-field" draggable={!f.error} onDragStart={e => drag(e, { field: f.name })}>
          <button className="vx-plain" disabled={!!f.error} title={`${f.error ?? f.description}${f.unit ? ` (${f.unit})` : ""}\nColumn: ${f.name}`} onClick={() => add(smartShelf(explore, f), makePill(f))}>{icon(f)}<span>{f.label}</span></button>
          <Menu label={`More for ${f.label}`} className="vx-icon" text="⋯">{close => <FieldMenu field={f} scope={scope} onAdd={(s, role2) => { add(s, makePill(f, role2)); close(); }} onFilter={() => { addFilter(f); close(); }}
            onHistogram={() => { onChange({ ...preset({ ...emptyExplore(table.name), shelves: { ...emptyExplore().shelves, rows: [makePill(f, "measure")] } }, "histogram", list), view: "chart" }); close(); }}
            onEdit={f.group === "Calculated" ? () => { const i = shared.calculations.findIndex(c => c.name === f.name); setEditing({ index: i, ...shared.calculations[i] }); close(); } : undefined}
            onDelete={f.group === "Calculated" ? () => { onShared({ calculations: shared.calculations.filter(c => c.name !== f.name) }); close(); } : undefined} />}</Menu>
          {f.error && <small className="vx-error">{f.error}</small>}
        </div>)}</section>; })}
        {!shownFields.length && <small>No fields match “{search}”.</small>}
      </div>
      <button className="secondary" onClick={() => setEditing({ index: -1, name: "", formula: "" })}>+ Calculated field</button>
    </aside>

    <div className="vx-cards">
      <section className="vx-box vx-filters" onDragOver={accepts} onDragLeave={leave} onDrop={e => drop(e, "filters")}>
        <h4>Filters <Menu label="Add a filter" className="vx-add" text="+">{close => <FieldPicker fields={list} onPick={f => { addFilter(f); close(); }} />}</Menu></h4>
        {shared.filters.map(f => <FilterCard key={f.id} filter={f} fields={fields} scope={scope} shared onChange={patch => onShared({ filters: shared.filters.map(x => x.id === f.id ? { ...x, ...patch } : x) })}
          onRemove={() => onShared({ filters: shared.filters.filter(x => x.id !== f.id) })} onShare={() => { onShared({ filters: shared.filters.filter(x => x.id !== f.id) }); onChange({ filters: [...explore.filters, f] }); }} />)}
        {explore.filters.map(f => <FilterCard key={f.id} filter={f} fields={fields} scope={scope} shared={false} onChange={patch => onChange({ filters: explore.filters.map(x => x.id === f.id ? { ...x, ...patch } : x) })}
          onRemove={() => onChange({ filters: explore.filters.filter(x => x.id !== f.id) })} onShare={() => { onChange({ filters: explore.filters.filter(x => x.id !== f.id) }); onShared({ filters: [...shared.filters, f] }); }} />)}
        {!shared.filters.length && !explore.filters.length && <small>Drop any field here, or press +.</small>}
      </section>
      <section className="vx-box">
        <h4>Marks</h4>
        <select aria-label="Mark type" value={explore.mark} onChange={e => onChange({ mark: e.target.value as Mark })}>{MARKS.map(([m, n]) => <option key={m} value={m}>{n}{m === "auto" && drawn ? ` (${MARKS.find(([k]) => k === drawn.mark)?.[1]})` : ""}</option>)}</select>
        {(["color", "size", "label", "detail", "tooltip"] as Shelf[]).map(shelfView)}
      </section>
      <details className="vx-box"><summary>Analysis and axes</summary>
        <Check text="Aggregate measures" on={explore.aggregate} set={aggregate => onChange({ aggregate })} />
        <Check text="Stack totals" on={explore.stack} set={stack => onChange({ stack })} />
        <Check text="Show value labels" on={explore.labels} set={labels => onChange({ labels })} />
        <Check text="Include zero" on={explore.zero} set={zero => onChange({ zero })} />
        <Check text="Logarithmic axis" on={explore.log} set={log => onChange({ log })} />
        <Check text="Same axis range in every pane" on={explore.shared_axis} set={shared_axis => onChange({ shared_axis })} />
        <Check text="Trend line (two numeric axes)" on={explore.trend} set={trend => onChange({ trend })} />
        <label>Reference line<select value={explore.reference} onChange={e => onChange({ reference: e.target.value as Explore["reference"] })}><option value="none">None</option><option value="average">Average of marks</option><option value="median">Median of marks</option><option value="constant">Fixed value</option></select></label>
        {explore.reference === "constant" && <label>Value<NumberInput value={explore.constant} onCommit={v => onChange({ constant: v ?? 0 })} /></label>}
      </details>
    </div>

    <div className="vx-main">
      <div className="vx-tools" role="toolbar" aria-label="Worksheet tools">
        <Menu label="Show me chart types" className="secondary" text="Show me ▾">{close => <div className="vx-presets">{PRESETS.map(p => { const ok = !!preset(explore, p.key, list.filter(f => !f.error)); return <button key={p.key} className="vx-plain" disabled={!ok} onClick={() => { show_me(p.key); close(); }}><b>{p.label}</b><small>{p.needs}</small></button>; })}</div>}</Menu>
        <button className="secondary" onClick={() => set({ ...explore.shelves, columns: explore.shelves.rows, rows: explore.shelves.columns })}>Swap axes</button>
        <button className="secondary" disabled={!canSort} aria-label="Sort by value, high to low" title="Sort by value, high to low" onClick={() => sortBy("descending")}>Sort ↓</button>
        <button className="secondary" disabled={!canSort} aria-label="Sort by value, low to high" title="Sort by value, low to high" onClick={() => sortBy("ascending")}>Sort ↑</button>
        <button className="secondary" onClick={() => onChange({ ...emptyExplore(table.name) })}>Clear</button>
        <div className="vx-views" role="group" aria-label="View">{([["chart", "Chart"], ["table", "Summary"], ["rows", "Rows"]] as const).map(([v, n]) => <button key={v} aria-pressed={explore.view === v} onClick={() => onChange({ view: v })}>{n}</button>)}</div>
        <Menu label="Export" className="secondary" text="Export ▾">{close => <div className="vx-presets">
          <button className="vx-plain" disabled={!drawn || explore.view !== "chart"} onClick={() => { close(); downloadPng(svg.current!, `${slug}.png`).catch(e => setNote(String(e.message ?? e))); }}><b>Image (PNG)</b><small>The chart as drawn</small></button>
          <button className="vx-plain" disabled={!drawn} onClick={() => { close(); const t = summaryTable()!; csv(toCsv(t.heads, t.rows), "summary"); }}><b>Summary (CSV)</b><small>One row per mark</small></button>
          <button className="vx-plain" onClick={async () => { close(); setNote("Preparing rows…"); try { const r = await post<RowPage>("rows", { ...scope, filters: sheet.filters.map(wireFilter), limit: 50000 }); csv(toCsv(r.fields.map(f => f.name), r.columns[0]?.map((_, i) => r.columns.map(c => c[i])) ?? []), "rows"); setNote(r.total > 50000 ? `Exported the first 50,000 of ${r.total.toLocaleString()} rows. Filter to export the rest.` : ""); } catch (e) { setNote(String((e as Error).message)); } }}><b>Matching rows (CSV)</b><small>Every column, up to 50,000 rows</small></button>
        </div>}</Menu>
      </div>
      {shelfView("columns")}{shelfView("rows")}
      {note && <p className="vx-hint" role="status">{note}</p>}
      {missing.length > 0 && <p className="vx-hint" role="status">Left out because this table does not have it: {missing.map(p => p.field).join(", ")}.</p>}
      {sheet.error && <p role="alert" className="notice">{sheet.error}</p>}
      {choice && <SelectionBar choice={choice} fields={fields} onClose={() => setChoice(null)} onApply={(c, exclude) => onChange({ filters: addChoice(explore.filters, c, exclude) })}
        onRows={() => { onChange({ view: "rows", filters: choice.reduce((all, c) => addChoice(all, c, false), explore.filters) }); }} />}
      <div className="vx-surface" aria-busy={sheet.loading} onDragOver={accepts} onDragLeave={leave} onDrop={e => { const d = dropped(e), f = fields.get(d?.field ?? ""); leave(e); e.preventDefault(); if (f && !f.error) add(smartShelf(explore, f), makePill(f)); }}>
        {explore.view === "rows" ? <RowsView scope={scope} filters={sheet.filters} />
          : sheet.empty ? <div className="vz-empty"><h3>Drop fields on Columns and Rows</h3><p>Click a field to place it automatically, or choose a chart from Show me.</p></div>
          : !drawn ? !sheet.error && <p role="status" className="vz-loading">Reading full-resolution data…</p>
          : !drawn.result.marks ? <div className="vz-empty"><h3>No rows match</h3><p>Every row is filtered out, or these runs have no values here. Change or switch off a filter.</p></div>
          : explore.view === "table" ? <Table {...summaryTable()!} kinds={drawn.result.dimensions.map(d => d.type)} />
          : <Chart explore={drawn.explore} mark={drawn.mark} plan={drawn.plan} result={drawn.result} fields={fields} runOrder={drawn.result.run_order} svgRef={svg} onSelect={setChoice}
            onBrush={(p, min, max) => onChange({ filters: [...explore.filters.filter(f => !(f.field === p.field && f.type === "range" && !f.exclude)), newFilter(p.field, { type: "range", min, max, agg: p.role === "measure" && explore.aggregate ? p.agg : null })] })} />}
      </div>
      {drawn && explore.view !== "rows" && <Status result={drawn.result} />}
    </div>
    {editing && <CalcEditor start={editing} calculations={shared.calculations} fields={list} scope={{ ...scope, calculations: shared.calculations }} onClose={() => setEditing(null)}
      onSave={(calculations, renamed) => { onShared({ calculations }); if (renamed) set(Object.fromEntries(SHELVES.map(s => [s, explore.shelves[s].map(p => p.field === renamed[0] ? { ...p, field: renamed[1] } : p)])) as Explore["shelves"]); setEditing(null); }} />}
  </div>;
}

export function Status({ result: r }: { result: Result }) {
  return <p className="vx-status">{r.marks.toLocaleString()} marks from {r.matched_rows.toLocaleString()} of {r.source_rows.toLocaleString()} rows in {r.runs.length} run{r.runs.length === 1 ? "" : "s"}.
    {r.sampled && ` Showing an even sample of ${r.marks.toLocaleString()} rows; filter to see them all.`}
    {!r.sampled && r.total_marks > r.marks && ` Only the first ${r.marks.toLocaleString()} of ${r.total_marks.toLocaleString()} marks are drawn. Bin or filter a field to fit them.`}</p>;
}
const Check = ({ text, on, set }: { text: string; on: boolean; set: (v: boolean) => void }) => <label className="vz-check"><input type="checkbox" checked={on} onChange={e => set(e.target.checked)} /> {text}</label>;

function FieldPicker({ fields, onPick }: { fields: Field[]; onPick: (f: Field) => void }) {
  const [search, setSearch] = useState("");
  const found = fields.filter(f => !f.error && `${f.label} ${f.name}`.toLowerCase().includes(search.toLowerCase()));
  return <div className="vx-picker"><input type="search" aria-label="Find a field" placeholder="Find a field" value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && found[0]) onPick(found[0]); }} />
    <div>{found.map(f => <button key={f.name} className="vx-plain" title={f.description} onClick={() => onPick(f)}>{icon(f)}<span>{f.label}</span></button>)}{!found.length && <small>No fields match.</small>}</div></div>;
}

function FieldMenu({ field: f, scope, onAdd, onFilter, onHistogram, onEdit, onDelete }: { field: Field; scope: Scope; onAdd: (s: Shelf, role?: Field["role"]) => void; onFilter: () => void; onHistogram: () => void; onEdit?: () => void; onDelete?: () => void }) {
  const { data } = useDomain(scope, f.name, "", !f.aggregate && !f.error);
  const other = f.role === "measure" ? "dimension" : "measure";
  return <div className="vx-pillmenu"><b>{f.label}</b>{f.description && <small>{f.description}</small>}
    {data && <small>{data.distinct.toLocaleString()} distinct values{data.min !== undefined && `, ${short(data.min)} to ${short(data.max!)}, median ${short(data.median!)}`}{data.nulls ? `, ${data.nulls.toLocaleString()} missing` : ""}</small>}
    {!f.error && <><label>Add to<select value="" onChange={e => onAdd(e.target.value as Shelf)}><option value="" disabled>Choose a shelf</option>{SHELVES.map(s => <option key={s} value={s}>{SHELF_NAMES[s]}</option>)}</select></label>
      <button className="vx-plain" onClick={onFilter}>Filter</button>
      {!f.aggregate && <button className="vx-plain" onClick={() => onAdd("rows", other)}>Add to Rows as a {other}</button>}
      {!f.aggregate && f.type === "num" && f.name !== "@rows" && <button className="vx-plain" onClick={onHistogram}>Show its histogram</button>}</>}
    {onEdit && <button className="vx-plain" onClick={onEdit}>Edit formula</button>}{onDelete && <button className="vx-plain" onClick={onDelete}>Delete field</button>}
  </div>;
}

function PillMenu({ pill: p, field: f, shelf, explore, onPatch, onMove, onRemove, onFilter }: { pill: Pill; field?: Field; shelf: Shelf; explore: Explore; onPatch: (p: Partial<Pill>) => void; onMove: (s: Shelf) => void; onRemove: () => void; onFilter: () => void }) {
  const numeric = f?.type === "num";
  return <div className="vx-pillmenu"><b>{f?.label ?? p.field}</b>
    {f && !f.aggregate && <label>Use as<select value={p.role} onChange={e => { const role = e.target.value as Pill["role"]; const { id: _id, ...fresh } = makePill(f, role); onPatch(fresh); }}><option value="dimension">Dimension (splits the data)</option><option value="measure">Measure (is summarized)</option></select></label>}
    {p.role === "measure" && f && !f.aggregate && <label>Summarize by<select value={p.agg} onChange={e => onPatch({ agg: e.target.value as Agg })}>{AGGS.filter(([a]) => f.type !== "text" || ["count", "countd"].includes(a)).map(([a, n]) => <option key={a} value={a}>{n}</option>)}</select></label>}
    {p.role === "measure" && <label>Table calculation<select value={p.calc} onChange={e => onPatch({ calc: e.target.value as Pill["calc"] })}>{TABLE_CALCS.map(([a, n]) => <option key={a} value={a}>{n}</option>)}</select></label>}
    {p.role === "dimension" && numeric && <><label>Show as<select value={p.continuous ? "axis" : "headers"} onChange={e => onPatch({ continuous: e.target.value === "axis", bin: e.target.value === "axis" ? "auto" : typeof p.bin === "number" ? p.bin : null })}><option value="axis">Continuous axis</option><option value="headers">Separate values</option></select></label>
      <label>Bins<select value={typeof p.bin === "number" ? "size" : p.bin ?? "none"} onChange={e => onPatch({ bin: e.target.value === "none" ? null : e.target.value === "size" ? 1 : e.target.value as "auto" | "histogram" })}><option value="none">Every value</option><option value="auto">Automatic, fine</option><option value="histogram">Automatic, about 30</option><option value="size">Set a size</option></select></label>
      {typeof p.bin === "number" && <label>Bin size{f?.unit && ` (${f.unit})`}<NumberInput value={p.bin} min={0} onCommit={v => onPatch({ bin: v && v > 0 ? v : 1 })} /></label>}</>}
    {p.role === "dimension" && !p.continuous && <label>Order<select value={p.sort} onChange={e => onPatch({ sort: e.target.value as Pill["sort"] })}><option value="natural">A to Z, low to high</option><option value="reverse">Z to A, high to low</option><option value="descending">By value, largest first</option><option value="ascending">By value, smallest first</option></select></label>}
    <label>Move to<select value={shelf} onChange={e => onMove(e.target.value as Shelf)}>{SHELVES.map(s => <option key={s} value={s}>{SHELF_NAMES[s]}{s === shelf ? " (here)" : ""}</option>)}</select></label>
    {f && <button className="vx-plain" onClick={onFilter}>Filter{p.role === "measure" && explore.aggregate ? " by this result" : ""}</button>}<button className="vx-plain" onClick={onRemove}>Remove</button>
  </div>;
}

function Table({ heads, rows, kinds }: { heads: string[]; rows: Value[][]; kinds: Kind[] }) {
  const [sort, setSort] = useState<[number, 1 | -1] | null>(null), [page, setPage] = useState(0);
  const sorted = useMemo(() => { if (!sort) return rows; const [c, dir] = sort; return [...rows].sort((a, b) => { const x = a[c], y = b[c]; if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1; return dir * (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })); }); }, [rows, sort]);
  const last = Math.max(0, Math.ceil(rows.length / 200) - 1), at = Math.min(page, last);
  return <><div className="vz-table-wrap vz-data-scroll" tabIndex={0} aria-label="Summary table"><table className="vz-table"><thead><tr>{heads.map((h, i) => <th key={i} aria-sort={sort?.[0] === i ? sort[1] > 0 ? "ascending" : "descending" : "none"}><button className="vx-plain" onClick={() => setSort(sort?.[0] === i ? sort[1] > 0 ? [i, -1] : null : [i, 1])}>{h}{sort?.[0] === i ? sort[1] > 0 ? " ↑" : " ↓" : ""}</button></th>)}</tr></thead>
    <tbody>{sorted.slice(at * 200, at * 200 + 200).map((r, i) => <tr key={i}>{r.map((v, c) => <td key={c}>{show(v, kinds[c] ?? "num", 6)}</td>)}</tr>)}</tbody></table></div>
    {last > 0 && <Pages from={at * 200} count={Math.min(200, rows.length - at * 200)} total={rows.length} onMove={d => setPage(at + d)} />}</>;
}
type RowPage = { fields: Field[]; columns: Value[][]; total: number; offset: number };
function RowsView({ scope, filters }: { scope: Scope; filters: Filter[] }) {
  const [page, setPage] = useState(0), [sort, setSort] = useState<{ field: string; descending: boolean } | null>(null);
  const wire = filters.filter(f => !f.agg).map(wireFilter), key = JSON.stringify([scope, wire]);
  useEffect(() => setPage(0), [key]);
  const { data, error, loading } = usePost<RowPage>("rows", { ...scope, filters: wire, offset: page * 100, limit: 100, sort: sort?.field ?? null, descending: sort?.descending ?? false });
  if (error) return <p role="alert" className="notice">{error}</p>;
  if (!data) return <p role="status" className="vz-loading">Reading rows…</p>;
  return <div aria-busy={loading}>{filters.some(f => f.agg) && <p className="vx-hint">Filters on summarized values apply to marks, not to these rows.</p>}
    <div className="vz-table-wrap vz-data-scroll" tabIndex={0} aria-label="Matching rows"><table className="vz-table"><thead><tr>{data.fields.map(f => <th key={f.name} title={f.description}><button className="vx-plain" onClick={() => { setPage(0); setSort(sort?.field === f.name ? sort.descending ? null : { field: f.name, descending: true } : { field: f.name, descending: false }); }}>{f.label}{sort?.field === f.name ? sort.descending ? " ↓" : " ↑" : ""}</button></th>)}</tr></thead>
      <tbody>{data.columns[0]?.map((_, i) => <tr key={i}>{data.columns.map((c, k) => <td key={k} title={show(c[i], data.fields[k].type, 12)}>{show(c[i], data.fields[k].type, 8)}</td>)}</tr>)}</tbody></table></div>
    <Pages from={data.offset} count={data.columns[0]?.length ?? 0} total={data.total} onMove={d => setPage(page + d)} /></div>;
}
const Pages = ({ from, count, total, onMove }: { from: number; count: number; total: number; onMove: (d: number) => void }) => <div className="vz-pagination"><button className="secondary" disabled={!from} onClick={() => onMove(-1)}>← Previous</button>
  <span>{count ? `Rows ${(from + 1).toLocaleString()}–${(from + count).toLocaleString()} of ${total.toLocaleString()}` : "No rows match"}</span><button className="secondary" disabled={from + count >= total} onClick={() => onMove(1)}>Next →</button></div>;

const EXAMPLES = ["[alpha] / [beta]", "IF [included] THEN \"Kept\" ELSE \"Rejected\" END", "SUM([alpha]) / SUM([beta])", "ROUND([Elapsed time] / 60, 0)"];
function CalcEditor({ start, calculations, fields, scope, onSave, onClose }: { start: { index: number; name: string; formula: string }; calculations: Calculation[]; fields: Field[]; scope: Scope;
  onSave: (all: Calculation[], renamed?: [string, string]) => void; onClose: () => void }) {
  const [name, setName] = useState(start.name), [text, setText] = useState(start.formula);
  const box = useRef<HTMLDialogElement>(null), area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { box.current?.showModal(); }, []);
  const next = { name: name.trim(), formula: text };
  const all = start.index < 0 ? [...calculations, next] : calculations.map((c, i) => i === start.index ? next : c);
  const taken = fields.some(f => f.name !== start.name && [f.name, f.label].some(n => n.toLowerCase() === next.name.toLowerCase()));
  const ready = !!next.name && !taken && !!text.trim();
  const { data, error, loading } = usePost<CheckedCalc[]>("calculations", ready ? { ...scope, calculations: all } : null, 300);
  const mine = data?.find(c => c.name === next.name);
  const insert = (s: string) => { const a = area.current!; const at = a.selectionStart ?? text.length; setText(text.slice(0, at) + s + text.slice(a.selectionEnd ?? at)); requestAnimationFrame(() => { a.focus(); a.setSelectionRange(at + s.length, at + s.length); }); };
  const problem = taken ? "That name is already a field." : error || mine?.error;
  return <dialog className="vz-dialog vx-calc" ref={box} onClose={onClose} aria-labelledby="vx-calc-title">
    <h2 id="vx-calc-title">{start.index < 0 ? "New calculated field" : "Edit calculated field"}</h2>
    <label>Name<input type="text" maxLength={80} value={name} onChange={e => setName(e.target.value)} /></label>
    <label>Formula<textarea ref={area} rows={5} maxLength={2000} spellCheck={false} value={text} onChange={e => setText(e.target.value)} placeholder="[alpha] / [beta]" /></label>
    <label>Insert a field<select value="" onChange={e => insert(`[${e.target.value}]`)}><option value="" disabled>Choose a field</option>{fields.filter(f => f.name !== start.name).map(f => <option key={f.name} value={f.label.includes("]") ? f.name : f.name.startsWith("@") ? f.label : f.name}>{f.label}</option>)}</select></label>
    <p role="status" className={problem ? "notice" : "vx-hint"}>{problem ? problem : !ready ? "Give it a name and a formula." : loading || !mine ? "Checking…" : mine.aggregate ? "Works. Calculated once for each mark." : `Works. Calculated for every row; gives ${mine.type === "num" ? "numbers" : mine.type === "bool" ? "true or false" : "text"}.`}</p>
    <details><summary>Functions and examples</summary><p>Aggregates: SUM, AVG, MEDIAN, COUNT, COUNTD, MIN, MAX, STDEV, VAR. Logic: IF … THEN … ELSEIF … ELSE … END, AND, OR, NOT, ISNULL, IFNULL, ZN. Numbers: ABS, ROUND, FLOOR, CEILING, SQRT, POWER, LN, LOG, EXP, SIGN, INT, FLOAT. Text: CONTAINS, STARTSWITH, LEFT, RIGHT, LEN, UPPER, LOWER, STR.</p>
      {EXAMPLES.map(e => <button key={e} className="vx-link" onClick={() => setText(e)}>{e}</button>)}</details>
    <div className="vz-actions"><button disabled={!ready || loading || !mine || !!problem} onClick={() => onSave(all, start.index >= 0 && start.name !== next.name ? [start.name, next.name] : undefined)}>Save field</button><button className="secondary" onClick={() => box.current?.close()}>Cancel</button></div>
  </dialog>;
}
