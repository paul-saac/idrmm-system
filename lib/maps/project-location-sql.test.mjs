import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import pg from 'pg';

const bin = process.env.IDRMM_TEST_PG_BIN ?? 'C:\\Program Files\\PostgreSQL\\18\\bin';
test('location migrations preserve addresses and access policies and validate optional weather city IDs', {
  skip: !existsSync(join(bin, 'initdb.exe')), timeout: 90000,
}, async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'idrmm-map-sql-')), data = join(temporary, 'data');
  assert.ok(resolve(data).startsWith(resolve(temporary) + '\\'));
  const probe = createServer(); await new Promise(r => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port; await new Promise(r => probe.close(r));
  const run = (exe, args) => execFileSync(join(bin, exe), args, { windowsHide: true, timeout: 60000, stdio: exe === 'pg_ctl.exe' ? 'ignore' : 'pipe' });
  let started = false, client;
  try {
    run('initdb.exe', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8', '--no-sync']);
    run('pg_ctl.exe', ['-D', data, '-l', join(temporary, 'server.log'), '-o', `-h 127.0.0.1 -p ${port} -F`, '-w', 'start']); started = true;
    client = new pg.Client({ host: '127.0.0.1', port, user: 'postgres', database: 'postgres' }); await client.connect();
    await client.query(`create table public.projects(id bigint primary key, location text);
      insert into projects values(1,'Original site address');
      alter table projects enable row level security;
      create policy existing_project_policy on projects using (true);`);
    await client.query(readFileSync('supabase/migrations/0167_project_map_coordinates.sql', 'utf8'));
    await client.query(readFileSync('supabase/migrations/0168_project_weather_city.sql', 'utf8'));
    const existing = (await client.query('select * from projects')).rows[0];
    assert.equal(existing.location_city_id, null);
    await assert.rejects(client.query('update projects set location_city_id=-1 where id=1'), { code: '23514' });
    await client.query('update projects set location_city_id=1700926 where id=1');
    assert.equal(Number((await client.query('select location_city_id from projects')).rows[0].location_city_id), 1700926);
    await client.query('update projects set location_city_id=null where id=1');
    assert.equal(existing.location, 'Original site address');
    assert.equal(existing.location_latitude, null); assert.equal(existing.location_longitude, null);
    assert.equal((await client.query("select count(*)::int n from pg_policies where tablename='projects' and policyname='existing_project_policy'")).rows[0].n, 1);
    for (const values of [[null, 121], [14, null], [91, 121], [14, -181], ['NaN', 121], ['Infinity', 121]]) {
      await assert.rejects(client.query('update projects set location_latitude=$1,location_longitude=$2 where id=1', values), { code: '23514' });
    }
    await client.query('update projects set location_latitude=0,location_longitude=0 where id=1');
    await client.query('update projects set location_latitude=14.65,location_longitude=121.1 where id=1');
    assert.equal((await client.query('select location_latitude from projects')).rows[0].location_latitude, 14.65);
    await client.query('update projects set location_latitude=null,location_longitude=null where id=1');
  } finally {
    await client?.end();
    if (started) run('pg_ctl.exe', ['-D', data, '-m', 'immediate', '-w', 'stop']);
    assert.ok(resolve(temporary).startsWith(resolve(tmpdir()) + '\\'));
    rmSync(temporary, { recursive: true, force: true });
  }
});
