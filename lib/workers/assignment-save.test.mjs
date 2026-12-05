import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

let PGlite;
try { ({ PGlite } = createRequire(import.meta.url)("@electric-sql/pglite")); } catch { /* Optional database test dependency. */ }

test("worker selections save atomically for tasks and main tasks", { skip: !PGlite }, async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create table projects (id bigint primary key, project_manager_id uuid, foreman_id uuid);
      create table workers (id bigint primary key, profile_id uuid);
      create table estimate_tasks (id bigint primary key, project_id bigint not null);
      create table estimate_categories (id bigint primary key, project_id bigint not null);
      create table task_worker_assignments (task_id bigint references estimate_tasks, worker_id bigint references workers, primary key(task_id,worker_id));
      create table category_worker_assignments (category_id bigint references estimate_categories, worker_id bigint references workers, primary key(category_id,worker_id));
      create function project_workflow_role_allows_write(text) returns boolean language sql as
        $$ select current_setting('test.allow', true) = 'yes' $$;
      create function project_access_level(bigint) returns text language sql as $$ select 'edit'::text $$;
      insert into projects values (1, '00000000-0000-0000-0000-000000000001', null);
      insert into estimate_tasks values (1, 1);
      insert into estimate_categories values (1, 1);
      insert into workers values (10, null), (11, null), (12, '00000000-0000-0000-0000-000000000001');
      grant select, update on estimate_tasks, estimate_categories to authenticated;
      grant select on workers, projects to authenticated;
      grant select, insert, delete on task_worker_assignments, category_worker_assignments to authenticated;
    `);
    await db.exec(readFileSync(new URL("../../supabase/migrations/0182_atomic_worker_assignments.sql", import.meta.url), "utf8"));
    await db.exec("set role authenticated; set test.allow = 'yes'");
    for (const [kind, table] of [["task", "task_worker_assignments"], ["category", "category_worker_assignments"]]) {
      const save = ids => db.query("select save_work_item_workers(1, $1, 1, $2)", [kind, ids]);
      const assigned = async () => (await db.query(`select worker_id from ${table} order by worker_id`)).rows.map(row => Number(row.worker_id));
      await save([10]);
      await assert.rejects(save([99]), /foreign key/);
      assert.deepEqual(await assigned(), [10]);
      await save([11, 11, 12]);
      assert.deepEqual(await assigned(), [11]);
      await save([]);
      assert.deepEqual(await assigned(), []);
    }
    await db.exec("set test.allow = 'no'");
    await assert.rejects(db.query("select save_work_item_workers(1, 'task', 1, array[10]::bigint[])"), /not authorized/);
  } finally {
    await db.close();
  }
});
