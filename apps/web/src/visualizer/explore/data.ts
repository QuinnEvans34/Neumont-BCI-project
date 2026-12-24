import { useEffect, useState } from "react";
import { API } from "../../research/logger";
import { keyOf, type Run } from "../model";
import { pillKey, type Field, type Kind, type Pill, type TableInfo, type Value } from "./types";
import { AGGS, TABLE_CALCS } from "./types";

export async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const r = await fetch(`${API}/api/visualizer/${path}`, { method: "POST", signal, cache: "no-store",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 404 && data.detail === "Not Found" || r.status === 405) throw new Error("Restart the Python backend to load the worksheet builder.");
    throw new Error(typeof data.detail === "string" ? data.detail : `Request failed (${r.status})`);
  }
  return data;
}
export const refs = (runs: Run[]) => runs.map(({ kind, id }) => ({ kind, id }));

/** POST whenever the body changes, keeping the previous answer on screen while the next one loads. */
export function usePost<T>(path: string, body: unknown | null, delay = 150) {
  const key = body === null ? "" : JSON.stringify(body);
  const [state, setState] = useState<{ data: T | null; key: string; error: string }>({ data: null, key: "", error: "" });
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      post<T>(path, JSON.parse(key), controller.signal).then(data => setState({ data, key, error: "" }))
        .catch(e => { if (e.name !== "AbortError") setState(old => ({ ...old, key, error: e instanceof TypeError ? "The Python backend is not reachable." : String(e.message ?? e) })); });
    }, delay);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [path, key, delay]);
  return { data: key ? state.data : null, error: key && state.key === key ? state.error : "", loading: !!key && state.key !== key };
}
export function useTables(runs: Run[], revision: number) {
  return usePost<{ tables: TableInfo[] }>("fields", runs.length ? { runs: refs(runs), revision } : null, 0);
}

export function show(v: Value, type: Kind = "text", digits = 4): string {
  if (v === null || v === undefined) return "Null";
  if (type === "bool" && (v === 0 || v === 1)) return v ? "True" : "False";
  if (typeof v !== "number") return v;
  if (Math.abs(v) >= 1e15 || v !== 0 && Math.abs(v) < 1e-4) return v.toExponential(2);
  return v.toLocaleString(undefined, Math.abs(v) >= 1000 ? { maximumFractionDigits: 1 } : { maximumSignificantDigits: digits });
}
export function short(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e6 || a >= 1e4) return v.toLocaleString(undefined, { notation: "compact", maximumFractionDigits: 2 });
  if (a && a < 1e-3) return v.toExponential(1);
  return String(Number(v.toPrecision(6)));
}
export const units = (f?: Field) => f?.unit ? ` (${f.unit})` : "";
const baseName = (f: Field | undefined, name: string) => (f?.label ?? name).replace(/ \((µV²?|Hz)\)$/, "");
export function pillName(pill: Pill, field?: Field): string {
  const name = baseName(field, pill.field);
  if (pill.role === "dimension") return typeof pill.bin === "number" || pill.bin === "histogram" ? `${name} (binned)` : name;
  const agg = pill.agg === "calc" || field?.name === "@rows" && pill.agg === "sum" ? "" : AGGS.find(([a]) => a === pill.agg)?.[1] ?? "";
  const main = agg ? `${agg} of ${name}` : name;
  return pill.calc === "none" ? main : `${TABLE_CALCS.find(([c]) => c === pill.calc)?.[1]}: ${main}`;
}
export const axisName = (pill: Pill, field?: Field) => {
  const countlike = pill.role === "measure" && ["count", "countd"].includes(pill.agg);
  return pillName(pill, field) + (pill.calc === "percent" ? " (%)" : pill.calc === "rank" || countlike || field?.name === "@rows" ? "" : units(field));
};
export const samePill = (a: Pill, b: Pill) => pillKey(a) === pillKey(b);
export { keyOf };
