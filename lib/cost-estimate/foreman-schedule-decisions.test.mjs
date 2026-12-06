import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import pg from "pg";

const sql = readFileSync(new URL("../../supabase/migrations/0184_foreman_schedule_decisions.sql", import.meta.url), "utf8");
const foreman = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const shift = { kind: "task", id: 1, previousStart: "2026-12-07", previousEnd: "2026-12-07", start: "2026-12-09", end: "2026-12-10" };
const bin = process.env.IDRMM_TEST_PG_BIN ?? "C:\\Program Files\\PostgreSQL\\18\\bin";

test("Foreman adjustments and reasons commit together and history respects project access", {
  skip: !existsSync(join(bin, "initdb.exe")), timeout: 60000,
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), "idrmm-foreman-decisions-"));
  const data = join(dir, "data");
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const run = (exe, args) => execFileSync(join(bin, exe), args, { windowsHide: true, timeout: 15000, stdio: "ignore" });
  const db = new pg.Client({ host: "127.0.0.1", port, user: "postgres", database: "postgres" });
  let started = false;
  try {
    run("initdb.exe", ["-D", data, "-U", "postgres", "-A", "trust", "--no-locale", "--encoding=UTF8"]);
    run("pg_ctl.exe", ["-D", data, "-l", join(dir, "server.log"), "-o", `-h 127.0.0.1 -p ${port} -F`, "-w", "-t", "10", "start"]);
    started = true;
    await db.connect();
    await db.query(`
      create role anon; create role authenticated; create role service_role;
      create table profiles(id uuid primary key, first_name text, last_name text, role text, status text, invitation_pending boolean);
      create table projects(id bigint primary key, foreman_id uuid, archived_at timestamptz, working_days int[], holidays date[]);
      create table estimate_categories(id bigint primary key, project_id bigint, category_name text, planned_start_date date, planned_end_date date, is_milestone boolean);
      create table estimate_tasks(id bigint primary key, project_id bigint, category_id bigint, task_name text, planned_start_date date, planned_end_date date, is_milestone boolean);
      create table estimate_dependencies(project_id bigint, predecessor_key text, successor_key text);
      create function app_session_is_active() returns boolean language sql as $$select true$$;
      create function invitation_setup_complete() returns boolean language sql as $$select true$$;
      create function system_backup_maintenance() returns boolean language sql as $$select false$$;
      create function project_access_level(bigint) returns text language sql as $$select current_setting('test.access', true)$$;
      create function _project_access_level(bigint,uuid) returns text language sql as $$select current_setting('test.access', true)$$;
      create function system_backup_write_guard() returns trigger language plpgsql as $$begin return new; end$$;
      create function _equipment_work_complete(bigint,text) returns boolean language sql as $$select $2='task-3'$$;
      insert into profiles values ('${foreman}','Sample','Foreman','foreman','active',false), ('${other}','Other','Foreman','foreman','active',false);
      insert into projects values(1,'${foreman}',null,array[1,2,3,4,5],array[]::date[]);
      insert into estimate_categories values(1,1,'Site Works','2026-12-07','2026-12-11',false);
      insert into estimate_tasks values
        (1,1,1,'Excavation','2026-12-07','2026-12-07',false),
        (2,1,1,'Hauling','2026-12-08','2026-12-08',false),
        (3,1,1,'Inspection','2026-12-11','2026-12-11',false);
      insert into estimate_dependencies values(1,'task:1','task:2');
    `);
    await db.query(sql);
    await db.query("set test.access='edit'");
    const versionQuery = "select linked_schedule_context(1)->>'version' as version";
    const version = async () => (await db.query(versionQuery)).rows[0].version;
    const initial = await version();
    const save = (actor, reason, snapshot, changes) => db.query(
      "select record_foreman_schedule_decision(1,$1,'task',1,$2,$3,$4::jsonb)",
      [actor, reason, snapshot, JSON.stringify(changes)],
    );
    await db.query("set role authenticated");
    await assert.rejects(save(foreman, "Flooding", initial, [shift]), { code: "42501" });
    await db.query("reset role; set role service_role");
    await assert.rejects(save(other, "Flooding", initial, [shift]), { code: "42501" });
    await assert.rejects(save(foreman, " ", initial, [shift]), { code: "22023" });
    await assert.rejects(save(foreman, "Flooding", initial, [
      shift, { ...shift, id: 3, previousStart: "2026-12-11", previousEnd: "2026-12-11" },
    ]), { code: "22023" });
    await save(foreman, "Flooding", initial, [
      shift, { ...shift, id: 2, previousStart: "2026-12-08", previousEnd: "2026-12-08", start: "2026-12-11", end: "2026-12-11" },
    ]);
    await assert.rejects(save(foreman, "Stale write", initial, [shift]), { code: "40001" });
    await db.query("reset role");
    const updated = await version();
    await db.query("set role service_role");
    await save(foreman, "Crew resumed work", updated, []);
    await db.query("reset role; set role authenticated; set test.access='view'");
    const { rows } = await db.query("select list_foreman_schedule_decisions(1) as history");
    const [note, adjustment] = rows[0].history;
    assert.deepEqual(note.changes, []);
    assert.equal(adjustment.actor_name, "Sample Foreman");
    assert.equal(adjustment.reason, "Flooding");
    assert.deepEqual(adjustment.changes.map(({ taskName, previousStart, start, automatic }) => [taskName,previousStart,start,automatic]), [
      ["Excavation", "2026-12-07", "2026-12-09", false],
      ["Hauling", "2026-12-08", "2026-12-11", true],
    ]);
    await db.query("set test.access=''");
    await assert.rejects(db.query("select list_foreman_schedule_decisions(1)"), { code: "42501" });
    await assert.rejects(db.query("delete from foreman_schedule_decisions"), { code: "42501" });
  } finally {
    await db.end();
    if (started) run("pg_ctl.exe", ["-D", data, "-m", "immediate", "stop"]);
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
