import { useState } from "react";
import type { Run } from "../model";
import Chart from "./Chart";
import { SelectionBar, Status, addChoice, useSheet, type Shared } from "./Explorer";
import { summary } from "./Filters";
import type { Explore, Field, TableInfo } from "./types";

type Item = { id: number; name: string; gate: number; explore: Explore };
/** Every worksheet on one page. Picking a mark filters all of them. */
export default function Dashboard({ runs, tables, sheets, hidden, shared, onShared, onHide, onOpen }: {
  runs: Run[]; tables: TableInfo[]; sheets: Item[]; hidden: number[]; shared: Shared; onShared: (patch: Partial<Shared>) => void; onHide: (hidden: number[]) => void; onOpen: (id: number) => void;
}) {
  const fields = new Map<string, Field>(tables.flatMap(t => t.fields).map(f => [f.name, f]));
  if (!sheets.length) return <div className="vz-empty"><h3>No worksheets yet</h3><p>Add a sheet and choose Worksheet builder. It appears here automatically.</p></div>;
  return <>
    <div className="vx-dash-bar">{sheets.map(s => <label key={s.id} className="vz-check"><input type="checkbox" checked={!hidden.includes(s.id)} onChange={e => onHide(e.target.checked ? hidden.filter(id => id !== s.id) : [...hidden, s.id])} /> {s.name}</label>)}</div>
    {shared.filters.length > 0 ? <div className="vx-dash-bar vx-chips" aria-label="Filters on every worksheet">{shared.filters.map(f => <span key={f.id}>{fields.get(f.field)?.label ?? f.field}: {summary(f, fields)}{!f.enabled && " (off)"}
      <button className="vx-icon" aria-label={`Remove filter on ${fields.get(f.field)?.label ?? f.field}`} onClick={() => onShared({ filters: shared.filters.filter(x => x.id !== f.id) })}>×</button></span>)}</div>
      : <p className="vx-hint">Click a mark to filter every worksheet that has the same field.</p>}
    <div className="vx-dash">{sheets.filter(s => !hidden.includes(s.id)).map(s => <Tile key={s.id} item={s} runs={runs} tables={tables} shared={shared} onShared={onShared} onOpen={() => onOpen(s.id)} />)}</div>
  </>;
}

function Tile({ item, runs, tables, shared, onShared, onOpen }: { item: Item; runs: Run[]; tables: TableInfo[]; shared: Shared; onShared: (patch: Partial<Shared>) => void; onOpen: () => void }) {
  const { drawn, error, empty, table, fields } = useSheet({ runs, gate: item.gate, explore: item.explore, shared, tables });
  const [choice, setChoice] = useState<Parameters<typeof SelectionBar>[0]["choice"] | null>(null);
  return <section aria-label={item.name}><h3>{item.name}<button className="secondary" onClick={onOpen}>Edit</button></h3>
    {error && <p role="alert" className="notice">{error}</p>}
    {choice && <SelectionBar choice={choice} fields={fields} onClose={() => setChoice(null)} onApply={(c, exclude) => { onShared({ filters: addChoice(shared.filters, c, exclude) }); setChoice(null); }} />}
    {!table ? <p>These runs do not have this worksheet’s table.</p> : empty ? <p>This worksheet has no fields yet.</p>
      : !drawn ? !error && <p role="status" className="vz-loading">Reading data…</p> : !drawn.result.marks ? <p>No rows match the filters.</p>
      : <div className="vx-surface"><Chart compact explore={drawn.explore} mark={drawn.mark} plan={drawn.plan} result={drawn.result} fields={fields} runOrder={drawn.result.run_order} onSelect={setChoice} /><Status result={drawn.result} /></div>}
  </section>;
}
