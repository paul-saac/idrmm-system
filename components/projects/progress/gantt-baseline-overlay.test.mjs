import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";

function load(path, imports = {}) {
  const exports = {};
  const source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  runInNewContext(source, { exports, Date, require: name => {
    assert.ok(name in imports, `Unexpected dependency ${name}`);
    return imports[name];
  }});
  return exports;
}
const model = load("../../../lib/cost-estimate/baseline-model.ts");
const overlay = load("./gantt-baseline-overlay.ts", { "@/lib/cost-estimate/baseline-model": model });
const row = (key, changes = {}) => ({ key, name: key, parent: null, start: "2026-11-03", end: "2026-11-04", milestone: false, ...changes });
const baseline = rows => ({ id: 1, project_id: 1, name: "Baseline", snapshot: { rows, links: [], workingDays: [1,2,3,4,5,6], holidays: [] } });
const date = iso => new Date(`${iso}T00:00:00`);
const days = ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"].map(date);

test("saved bars match current row identities after renaming, reordering and deletion without replacing live data", () => {
  const saved = baseline([row("category:1"), row("task:1", { parent: "category:1" }), row("task:2"), row("task:99")]);
  const current = [{ id: "2", name: "Renamed", progress: 60, start: date("2026-12-01"), equipment: [7] }, { id: "phase-1" }, { id: "1" }, { id: "3" }, { id: "__filler_0" }];
  const before = JSON.stringify({ saved, current });
  const bars = overlay.baselineOverlayGeometry(saved, current, days, 60, 34);
  assert.deepEqual(Array.from(bars, bar => bar.id), ["2", "phase-1", "1"]);
  assert.equal(bars[0].name, "task:2");
  assert.equal(bars[0].y, 34 * 0.62);
  assert.equal(bars[1].y, 34 + 34 * 0.62);
  assert.equal(bars[1].summary, true);
  assert.equal(bars[2].y, 68 + 34 * 0.62);
  assert.equal(bars[0].x1, 120);
  assert.equal(bars[0].x2, 240); // inclusive November 4 finish
  assert.equal(JSON.stringify({ saved, current }), before);
});

test("collapsed child rows produce no orphan baseline bars or shifted row positions", () => {
  const saved = baseline([row("category:1"), row("task:1", { parent: "category:1" }), row("category:2")]);
  const bars = overlay.baselineOverlayGeometry(saved, [{ id: "phase-1" }, { id: "phase-2" }], days, 60, 34);
  assert.equal(bars.length, 2);
  assert.equal(bars[1].id, "phase-2");
  assert.equal(bars[1].y, 34 + 34 * 0.62);
});

test("summary bounds roll up saved children and display extent ignores removed and invalid tasks", () => {
  const saved = baseline([row("category:1"), row("task:1", { parent: "category:1", start: "2026-10-01", end: "2027-03-01" }), row("task:99", { start: "2020-01-01" }), row("task:8", { start: null }), row("task:9", { end: "2026-11-01" })]);
  const extent = overlay.baselineOverlayExtent(saved, [{ id: "phase-1" }, { id: "8" }, { id: "9" }]);
  assert.equal(extent.min.getTime(), date("2026-10-01").getTime());
  assert.equal(extent.max.getTime(), date("2027-03-02").getTime());
  assert.equal(overlay.baselineOverlayExtent(null, [{ id: "1" }]), null);
  assert.equal(overlay.baselineOverlayExtent(saved, []), null);
});

test("baseline milestones align with saved end-day boundary at every zoom", () => {
  const saved = baseline([row("category:1", { milestone: true })]);
  const day = overlay.baselineOverlayGeometry(saved, [{ id: "phase-1" }], days, 60, 34)[0];
  assert.equal(day.x1, 240);
  assert.equal(day.x1, day.x2);
  for (const [dates, width, expected] of [
    [["2026-11-01", "2026-12-01", "2027-01-01"], 300, 40],
    [["2026-01-01", "2027-01-01"], 365, 308],
  ]) {
    const bar = overlay.baselineOverlayGeometry(saved, [{ id: "phase-1" }], dates.map(date), width, 34)[0];
    assert.ok(Math.abs(bar.x1 - expected) < 0.00001);
  }
});

test("month coordinates use real calendar boundaries across unequal month lengths", () => {
  const saved = baseline([row("task:1", { start: "2026-11-16", end: "2026-12-15" })]);
  const bar = overlay.baselineOverlayGeometry(saved, [{ id: "1" }], ["2026-11-01", "2026-12-01", "2027-01-01"].map(date), 300, 34)[0];
  assert.equal(bar.x1, 150);
  assert.ok(Math.abs(bar.x2 - (300 + 15 / 31 * 300)) < 0.00001);
});

test("passive gray baseline layer stays below current bars, off headers and out of pointer interactions", () => {
  const jsx = (type, props) => ({ type, props });
  const layer = load("./gantt-baseline-layer.tsx", {
    react: { useMemo: compute => compute() }, "react/jsx-runtime": { jsx, jsxs: jsx }, "./gantt-baseline-overlay": overlay,
  });
  const props = { baseline: baseline([row("task:1")]), rows: [{ id: "1" }], rowHeight: 34, dates: days, columnWidth: 60, header: false, height: 34, viewMode: "Day" };
  const group = layer.GanttBaselineLayer(props);
  assert.equal(group.props.pointerEvents, "none");
  assert.equal(group.props.fill, "#a1a1aa");
  const rect = group.props.children[0].props.children;
  assert.equal(rect.type, "rect");
  assert.equal(Number(rect.props.height), 34 * 0.3);
  assert.equal(rect.props.rx, "1");
  assert.equal(rect.props.ry, "1");
  assert.ok(rect.props.y >= 34 * 0.6 && rect.props.y + Number(rect.props.height) < 34);
  assert.equal(layer.GanttBaselineLayer({ ...props, header: true }), null);
  assert.equal(layer.GanttBaselineLayer({ ...props, baseline: null }), null);
});
