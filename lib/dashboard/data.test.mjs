import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { createElement } from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

function compile(source, mocks = {}) {
  const exports = {};
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  runInNewContext(code, { exports, require(name) {
    assert.ok(name in mocks, `Unexpected dependency: ${name}`);
    return mocks[name];
  } });
  return exports;
}

const calculate = compile(readFileSync(new URL("../task-progress/calculate.ts", import.meta.url), "utf8"));
const source = readFileSync(new URL("./data.ts", import.meta.url), "utf8") + "\nexport { summarizeProject };";
const dashboardMocks = {
  "@/lib/supabase/server": {},
  "@/lib/projects/data": {},
  "@/lib/cost-estimate/baseline-actions": {},
  "@/lib/cost-estimate/baseline-model": {},
  "@/lib/projects/schedule-assessment": {},
  "@/components/admin/dashboard/calendar-model": {},
  "@/lib/task-progress/calculate": calculate,
  "@/lib/equipment/data": {},
  "@/lib/workers/data": {},
};

test("dashboard spending matches saved progress totals, including task-less phases", async () => {
  const costs = { labor: 800, material: 350, equipment: 1200, other: 50 };
  const { summarizeProject } = compile(source, {
    ...dashboardMocks,
    "@/lib/cost-estimate/data": { getCostEstimate: async (id) => {
      assert.equal(id, 7);
      return { summary: { costsToDate: costs }, categories: [
        { weight: 100, percentComplete: 25, tasks: [], plannedStartDate: "2026-01-01", plannedEndDate: "2026-01-05" },
      ] };
    } },
  });
  const result = await summarizeProject({ id: 7, name: "Test", status: "ongoing", allocatedBudget: 5000, workingDays: [1, 2, 3, 4, 5], holidays: [] }, new Date("2026-01-03T00:00:00Z"));
  assert.equal(result.spent, 2400);
  assert.equal(result.remaining, 2600);
  assert.equal(result.progress, 25);
  assert.equal(result.scheduleAssessment, undefined);
});

test("Executive View assesses the current estimate with its saved progress and Baseline 0", async () => {
  const project = { id: 7, name: "Test", status: "ongoing", workingDays: [1, 2, 3, 4, 5], holidays: [] };
  const baseline = { slot: 0 };
  const estimate = { categories: [], summary: { costsToDate: calculate.ZERO_COSTS } };
  const taskRecords = { 5: { loggedDates: ["2026-01-07"] } };
  const categoryRecords = { 3: { loggedDates: ["2026-01-06"] } };
  const assessment = { risk: "high", reason: "Late finish", referenceDate: "2026-01-09", forecastDate: "2026-01-12", differenceDays: 3 };
  const { summarizeProject } = compile(source, {
    ...dashboardMocks,
    "@/lib/cost-estimate/data": { async getCostEstimateWithProgress(id, strict) {
      assert.equal(id, 7);
      assert.equal(strict, true);
      return { estimate, taskRecords, categoryRecords };
    } },
    "@/lib/cost-estimate/baseline-actions": { async listScheduleBaselines(id) {
      assert.equal(id, 7);
      return { baselines: [{ slot: 1 }, baseline] };
    } },
    "@/lib/cost-estimate/baseline-model": { latestBaselineSlot(rows, slot) {
      assert.equal(slot, 0);
      return rows.find(row => row.slot === slot);
    } },
    "@/lib/projects/schedule-assessment": { assessProjectSchedule(input) {
      assert.equal(input.project, project);
      assert.equal(input.categories, estimate.categories);
      assert.equal(input.taskRecords, taskRecords);
      assert.equal(input.categoryRecords, categoryRecords);
      assert.equal(input.baseline, baseline);
      assert.equal(input.today, "2026-01-08");
      return assessment;
    } },
  });
  const result = await summarizeProject(project, new Date("2026-01-07T16:00:00Z"), "2026-01-08");
  assert.deepEqual({ ...result.scheduleAssessment }, assessment);
});

test("Executive View shows high risk first and explains unassessed schedules", () => {
  const view = readFileSync(new URL("../../components/admin/dashboard/executive-view.tsx", import.meta.url), "utf8");
  const { ExecutiveView } = compile(view, {
    "react/jsx-runtime": jsx,
    "next/link": { default: "a" },
    "@/components/ui/empty-state": { EmptyState: ({ children }) => children },
  });
  const html = renderToStaticMarkup(createElement(ExecutiveView, { projects: [
    { id: 1, name: "Project A", scheduleAssessment: { risk: "unassessed", reason: "Baseline not set.", referenceDate: "2026-01-09", forecastDate: null, differenceDays: null } },
    { id: 2, name: "Project B", scheduleAssessment: { risk: "high", referenceDate: "2026-01-09", forecastDate: "2026-01-12", differenceDays: 3 } },
  ] }));
  assert.match(html, /Project B.*3 calendar days behind schedule.*Project A.*Not assessed.*Baseline not set\./);
  assert.match(html, /href="\/admin\/projects\/2"/);
  assert.match(html, /Jan 12, 2026/);
});
