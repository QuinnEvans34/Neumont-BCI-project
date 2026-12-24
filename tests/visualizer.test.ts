import test from "node:test";
import assert from "node:assert/strict";
import { assignHues, layout, tableCalc, ticks, toCsv, trend } from "../apps/web/src/visualizer/explore/layout.ts";
import { activeFilters, emptyExplore, makePill, newFilter, place, plan, preset, resolveMark, reviveExplore, type Explore, type Field, type Result, type Value } from "../apps/web/src/visualizer/explore/types.ts";

const field = (name: string, role: Field["role"], type: Field["type"] = role === "measure" ? "num" : "text"): Field => ({ name, label: name, unit: "", description: "", role, type, group: "Recorded" });
const run = field("@run", "dimension"), channel = field("channel", "dimension", "num"), alpha = field("alpha", "measure"), beta = field("beta", "measure"), elapsed = field("@elapsed", "dimension", "num"), count = field("@rows", "measure");
const all = [run, channel, alpha, beta, elapsed, count];
function sheet(patch: Partial<Explore["shelves"]>, more: Partial<Explore> = {}): Explore { const e = emptyExplore("t"); return { ...e, ...more, shelves: { ...e.shelves, ...patch } }; }
const result = (dimensions: Value[][], measures: Value[][]): Result => ({ dimensions: dimensions.map(values => ({ values, bin: null, type: "text" })), measures, marks: (dimensions[0] ?? measures[0]).length,
  total_marks: 0, sampled: false, source_rows: 0, matched_rows: 0, runs: [], run_order: [] });
const draw = (e: Explore, r: Result) => { const mark = resolveMark(e); return layout(e, mark, plan(e, mark), r); };

test("automatic marks follow the fields on the axes", () => {
  assert.equal(resolveMark(sheet({ columns: [makePill(elapsed)], rows: [makePill(alpha)] })), "line");
  assert.equal(resolveMark(sheet({ columns: [makePill(run)], rows: [makePill(alpha)] })), "bar");
  assert.equal(resolveMark(sheet({ columns: [makePill(alpha)], rows: [makePill(beta)] })), "circle");
  assert.equal(resolveMark(sheet({ columns: [makePill(run)], rows: [makePill(channel)], color: [makePill(alpha)] })), "heat");
});

test("two measures share a shelf as separate panes and outer dimensions become facets", () => {
  const e = sheet({ columns: [makePill(run), makePill(channel)], rows: [makePill(alpha), makePill(beta)] });
  const view = draw(e, result([["a", "a", "b"], [1, 2, 1]], [[1, 2, 3], [40, 50, 60]]));
  assert.deepEqual([view.cols.length, view.yAxes.length, view.panes.length], [2, 2, 4]);
  assert.deepEqual(view.panes[0].marks.map(m => [m.x, m.y]), [[1, 1], [2, 2]]);
  assert.deepEqual(view.panes[3].marks.map(m => [m.x, m.y]), [[1, 60]]);
  assert.ok(view.yAxes[0].max < 5 && view.yAxes[1].max > 60);
});

test("totals stack but averages never do", () => {
  const r = result([[1, 1], ["a", "b"]], [[2, 3]]);
  const totals = draw(sheet({ columns: [makePill(channel)], rows: [makePill(count)], color: [makePill(run)] }), r);
  assert.equal(totals.stacked, true);
  assert.deepEqual(totals.panes[0].marks.map(m => [m.y0, m.y]), [[0, 2], [2, 5]]);
  const averages = draw(sheet({ columns: [makePill(channel)], rows: [makePill(alpha)], color: [makePill(run)] }), r);
  assert.equal(averages.stacked, false);
  assert.deepEqual(averages.panes[0].marks.map(m => m.y), [2, 3]);
});

test("categories sort by value and nulls stay last in natural order", () => {
  const r = result([["b", null, "a"]], [[1, 9, 5]]);
  assert.deepEqual(draw(sheet({ columns: [makePill(run)], rows: [makePill(alpha)] }), r).xAxes[0].domain, ["a", "b", null]);
  assert.deepEqual(draw(sheet({ columns: [makePill(run, "dimension", { sort: "descending" })], rows: [makePill(alpha)] }), r).xAxes[0].domain, [null, "a", "b"]);
});

test("table calculations restart in each partition and keep gaps", () => {
  const order = [2, 1, 1, 2, 3], parts = ["a", "a", "b", "b", "b"], v = [3, 1, 10, null, 30];
  assert.deepEqual(tableCalc("running", v, parts, order), [4, 1, 10, null, 40]);
  assert.deepEqual(tableCalc("difference", v, parts, order), [2, null, null, null, 20]);
  assert.deepEqual(tableCalc("percent", v, parts, order), [75, 25, 25, null, 75]);
  assert.deepEqual(tableCalc("rank", v, parts, order), [1, 2, 2, null, 1]);
});

test("a value keeps its hue while others are filtered away and come back", () => {
  const known = new Map<string, number>();
  assignHues(known, ["a", "b", "c"]);
  const before = known.get("c");
  assignHues(known, ["c"]);
  assignHues(known, ["c", "z"]);
  assert.equal(known.get("c"), before);
  assignHues(known, ["a", "b", "c", "z"]);
  assert.equal(new Set(["a", "b", "c", "z"].map(k => known.get(k))).size, 4);
  const many = assignHues(new Map(), Array.from({ length: 12 }, (_, i) => i));
  assert.equal(many.size, 8);
});

test("axis ticks are round and trends are exact", () => {
  assert.deepEqual(ticks(0, 1), [0, .2, .4, .6, .8, 1]);
  assert.deepEqual(trend([[0, 1], [1, 3], [2, 5]]), { slope: 2, intercept: 1, r2: 1 });
  assert.equal(trend([[1, 1], [1, 2], [1, 3]]), null);
});

test("shelves move pills, presets fit the table and unfinished filters keep everything", () => {
  const pill = makePill(run), e = sheet({ columns: [pill] });
  const moved = place(e.shelves, "color", pill);
  assert.deepEqual([moved.columns.length, moved.color.length], [0, 1]);
  assert.equal(preset(e, "scatter", all)?.shelves?.rows[0].field, "beta");
  assert.equal(preset(e, "line", [run, alpha]), null);
  const known = (n: string) => all.some(f => f.name === n);
  assert.equal(activeFilters([newFilter("@run"), newFilter("gone", { values: ["x"] }), newFilter("alpha", { type: "range", min: 0 }), newFilter("alpha", { type: "range", min: 0, enabled: false })], known).length, 1);
});

test("damaged saved worksheets open with defaults", () => {
  assert.deepEqual(reviveExplore(null), emptyExplore());
  const e = reviveExplore({ table: "eeg", stack: "yes", shelves: { rows: [makePill(alpha), { nonsense: 1 }], columns: "x" }, filters: [null, { field: "a", type: "values" }] });
  assert.deepEqual([e.table, e.stack, e.shelves.rows.length, e.shelves.columns.length, e.filters.length], ["eeg", true, 1, 0, 1]);
});

test("CSV output quotes text and defuses spreadsheet formulas", () => {
  assert.equal(toCsv(["a", "b"], [["=1+1", -2], ['x"y', null]]), '"a","b"\r\n"\'=1+1",-2\r\n"x""y",');
});
