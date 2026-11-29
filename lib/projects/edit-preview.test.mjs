import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
function load(file, imports = {}) {
  const exports = {};
  const code = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, target: ts.ScriptTarget.ES2022 } }).outputText;
  runInNewContext(code, { exports, Map, Number, require: name => { assert.ok(name in imports, name); return imports[name]; } });
  return exports;
}
const cities = load("lib/projects/cities.ts", { "./philippine-cities.json": JSON.parse(readFileSync("lib/projects/philippine-cities.json", "utf8")) });
const location = load("lib/projects/location.ts", { "./cities": cities });
const { projectEditPreview } = load("lib/projects/edit-preview.ts", { "./location": location });

const original = { id: 1, name: "Before", holidays: ["2026-11-02"], status: "planning", archivedAt: null,
  projectManagerId: "pm1", projectManagerName: "First Manager", foremanId: "f1", foremanName: "First Foreman" };
function form() {
  const data = new FormData();
  for (const [key, value] of Object.entries({ projectName: " Updated ", location: "Marikina", allocatedBudget: "2000000.50",
    projectManagerId: "pm2", foremanId: "f2", startDate: "2026-11-01", targetEndDate: "2026-11-30", actualEndDate: "" })) data.set(key, value);
  for (const day of [1,2,3,4,5,6,7]) data.append("workingDays", String(day));
  return data;
}
test("all edited fields and lead names reflect together without touching hidden project state", () => {
  const before = structuredClone(original);
  const next = projectEditPreview(original, form(), [
    { id: "pm2", firstName: "New", lastName: "Manager", email: "pm@example.test" },
    { id: "f2", firstName: "New", lastName: "Foreman", email: "f@example.test" },
  ]);
  assert.equal(next.name, "Updated");
  assert.equal(next.location, "Marikina");
  assert.equal(next.allocatedBudget, 2000000.5);
  assert.equal(next.projectManagerName, "New Manager");
  assert.equal(next.foremanName, "New Foreman");
  assert.equal(next.startDate, "2026-11-01");
  assert.equal(next.targetEndDate, "2026-11-30");
  assert.equal(next.actualEndDate, null);
  assert.deepEqual(Array.from(next.workingDays), [1,2,3,4,5,6,7]);
  assert.deepEqual(next.holidays, original.holidays);
  assert.equal(next.status, original.status);
  assert.deepEqual(original, before);
});
test("turning all days off preserves an empty selection and blank budget", () => {
  const data = form(); data.delete("workingDays"); data.set("allocatedBudget", "");
  const next = projectEditPreview(original, data, []);
  assert.deepEqual(Array.from(next.workingDays), []);
  assert.equal(next.allocatedBudget, null);
});

test("a confirmed map pin appears immediately and can be cleared without losing the written address", () => {
  const data = form();
  data.set("locationLatitude", "14.6507"); data.set("locationLongitude", "121.1029");
  const next = projectEditPreview(original, data, []);
  assert.equal(next.locationLatitude, 14.6507);
  assert.equal(next.locationLongitude, 121.1029);
  data.set("locationLatitude", ""); data.set("locationLongitude", "");
  const cleared = projectEditPreview(next, data, []);
  assert.equal(cleared.locationLatitude, null);
  assert.equal(cleared.locationLongitude, null);
  assert.equal(cleared.location, "Marikina");
  const legacy = form();
  assert.equal(projectEditPreview(next, legacy, []).locationLatitude, next.locationLatitude);
});


test("selected city updates immediately from predefined coordinates and clearing retains the address", () => {
  const data = form(); data.set("locationCityId", "1700926");
  const next = projectEditPreview(original, data, []);
  assert.equal(next.locationCityId, 1700926);
  assert.equal(next.locationLatitude, cities.projectCity(1700926).latitude);
  data.set("locationCityId", "");
  const cleared = projectEditPreview(next, data, []);
  assert.equal(cleared.locationCityId, null);
  assert.equal(cleared.locationLatitude, null);
  assert.equal(cleared.locationLongitude, null);
  assert.equal(cleared.location, "Marikina");
});
