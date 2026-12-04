import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

function load(file, imports = {}, globals = {}) {
  const exports = {};
  const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, target: ts.ScriptTarget.ES2022 } }).outputText;
  runInNewContext(code, { exports, URL, URLSearchParams, Response, FormData, AbortSignal, Map, ...globals,
    require: name => { assert.ok(name in imports, `Unexpected dependency ${name}`); return imports[name]; } });
  return exports;
}
const dataset = JSON.parse(readFileSync('lib/projects/philippine-cities.json', 'utf8'));
const cities = load('lib/projects/cities.ts', { './philippine-cities.json': dataset });
const location = load('lib/projects/location.ts', { './cities': cities });
const model = load('lib/weather/model.ts');
const roles = load('lib/auth/roles.ts');
const payload = () => {
  const dates = Array.from({ length: 10 }, (_, i) => new Date(Date.UTC(2026, 10, 28 + i)).toISOString().slice(0, 10));
  return { timezone: 'Asia/Manila', current: { time: '2026-11-28T14:15', temperature_2m: 29.8,
    weather_code: 2, wind_speed_10m: 6.5, relative_humidity_2m: 79 }, daily: {
    time: dates, weather_code: dates.map((_, i) => [2, 3, 61, 95][i % 4]),
    temperature_2m_max: dates.map(() => 31), temperature_2m_min: dates.map(() => 24),
    precipitation_probability_max: dates.map((_, i) => [10, 20, 70, 90][i % 4]),
  }, hourly: {
    time: Array.from({ length: 240 }, (_, i) => new Date(Date.UTC(2026, 10, 28, i)).toISOString().slice(0, 16)),
    weather_code: Array(240).fill(2), temperature_2m: Array(240).fill(28), precipitation_probability: Array(240).fill(20),
  } };
};

test('bundled municipalities have unique IDs, disambiguating areas and valid coordinates', () => {
  assert.ok(dataset.locations.length > 1600);
  assert.equal(new Set(dataset.locations.map(c => c.id)).size, dataset.locations.length);
  for (const city of dataset.locations) {
    assert.ok(city.name && city.area);
    assert.ok(location.validCoordinates(city.latitude, city.longitude));
  }
  const sameName = dataset.locations.filter(c => c.name === 'San Mateo');
  assert.ok(sameName.length >= 2);
  assert.ok(new Set(sameName.map(c => c.area)).size >= 2);
});

test('city selection derives trusted coordinates, keeps the written address independent and rejects forged cities', () => {
  const data = new FormData();
  assert.equal(location.projectCoordinateInput(data).provided, false);
  data.set('locationCityId', '1700926'); data.set('locationLatitude', '99');
  data.set('locationLongitude', '-999'); data.set('location', 'Lot 4, written address');
  const selected = location.projectCoordinateInput(data);
  assert.equal(selected.error, null); assert.equal(selected.cityId, 1700926);
  assert.equal(selected.coordinates.latitude, cities.projectCity(1700926).latitude);
  assert.equal(data.get('location'), 'Lot 4, written address');
  data.set('locationCityId', ''); assert.equal(location.projectCoordinateInput(data).coordinates, null);
  for (const invalid of ['999999999', '1.5', 'Marikina', '-1', 'NaN']) {
    data.set('locationCityId', invalid); assert.match(location.projectCoordinateInput(data).error, /Select a city/);
  }
});

test('forecast parser retains Manila timestamps, missing readings, units and WMO descriptions', () => {
  const parsed = model.parseWeather(payload());
  assert.equal(parsed.temperature, 29.8); assert.equal(parsed.days.length, 10);
  assert.equal(parsed.days[2].rainChance, 70); assert.equal(parsed.asOf, '2026-11-28T14:15');
  const incomplete = payload(); incomplete.current.relative_humidity_2m = null; incomplete.current.wind_speed_10m = null;
  assert.equal(model.parseWeather(incomplete).humidity, null); assert.equal(model.parseWeather(incomplete).wind, null);
  for (const invalid of [null, {}, { ...payload(), timezone: 'GMT' }, { ...payload(), current: { time: 'bad' } },
    { ...payload(), daily: { ...payload().daily, temperature_2m_max: [null] } }]) assert.equal(model.parseWeather(invalid), null);
  assert.equal(model.weatherDescription(95), 'Thunderstorms'); assert.equal(model.weatherDescription(999), 'Weather conditions unavailable');
});

function route({ access = true, cityId = 1700926, dbError = null, found = true, key = '', fetch: request = async () => Response.json(payload()) } = {}) {
  const calls = { database: 0, provider: 0, mode: null };
  const weatherResponse = load('lib/weather/response.ts', { 'server-only': {}, './model': model }, {
    process: { env: { OPEN_METEO_API_KEY: key } }, fetch: (...args) => { calls.provider++; return request(...args); },
  });
  const GET = load('app/api/projects/[id]/weather/route.ts', {
    '@/lib/auth/project-access': { requireProjectAccess: async (_, mode) => { calls.mode = mode; return access ? {} : null; } },
    '@/lib/supabase/server': { createClient: async () => { calls.database++; return { from: table => {
      assert.equal(table, 'projects'); return { select: columns => { assert.equal(columns, 'location_city_id'); return {
        eq: () => ({ maybeSingle: async () => ({ data: found ? { location_city_id: cityId } : null, error: dbError }) }),
      }; } }; } }; } },
    '@/lib/projects/cities': cities, '@/lib/weather/response': weatherResponse,
  }).GET;
  return { calls, run: (id = '1') => GET(new Request('https://idrmm.test/api/projects/1/weather'), { params: Promise.resolve({ id }) }) };
}

test('weather enforces project-scoped view permission before database/provider access', async () => {
  const denied = route({ access: false }); assert.equal((await denied.run()).status, 403);
  assert.equal(denied.calls.database, 0); assert.equal(denied.calls.provider, 0);
  const invalid = route(); assert.equal((await invalid.run('-1')).status, 400); assert.equal(invalid.calls.database, 0);
  const allowed = route(); assert.equal((await allowed.run()).status, 200); assert.equal(allowed.calls.mode, 'view');
});

test('dashboard weather uses Marikina for administrators without reading a project', async () => {
  for (const role of [null, 'foreman', 'project_manager', 'admin', 'super_admin']) {
    let providerCalls = 0;
    const weatherResponse = load('lib/weather/response.ts', { 'server-only': {}, './model': model }, {
      process: { env: {} },
      fetch: async url => {
        providerCalls++;
        const city = cities.projectCity(cities.MARIKINA_CITY_ID);
        assert.equal(city.name, 'Marikina City');
        assert.equal(url.searchParams.get('latitude'), String(city.latitude));
        assert.equal(url.searchParams.get('longitude'), String(city.longitude));
        return Response.json(payload());
      },
    });
    const { GET } = load('app/api/dashboard/weather/route.ts', {
      '@/lib/auth/session': { getSessionProfile: async () => role ? { role } : null },
      '@/lib/auth/roles': roles,
      '@/lib/projects/cities': cities,
      '@/lib/weather/response': weatherResponse,
    });
    const allowed = role === 'admin' || role === 'super_admin';
    const response = await GET(new Request('https://idrmm.test/api/dashboard/weather?projectId=1&cityId=1'));
    assert.equal(response.status, allowed ? 200 : 403);
    assert.equal(providerCalls, allowed ? 1 : 0);
    if (allowed) assert.equal((await response.json()).cityId, cities.MARIKINA_CITY_ID);
  }
});

test('unselected city, missing projects and database failures never call the weather provider', async () => {
  const empty = route({ cityId: null }); const response = await empty.run(); assert.equal(response.status, 200);
  assert.equal((await response.json()).weather, null); assert.equal(empty.calls.provider, 0);
  const failed = route({ dbError: { code: '42703' } }); assert.equal((await failed.run()).status, 503); assert.equal(failed.calls.provider, 0);
  assert.equal((await route({ found: false }).run()).status, 404);
});

test('only city coordinates leave the server; forecast uses Celsius, Manila time and ten-minute caching', async () => {
  const check = route({ fetch: async (url, options) => {
    assert.equal(url.origin, 'https://api.open-meteo.com'); assert.equal(url.searchParams.get('forecast_days'), '10');
    assert.equal(url.searchParams.get('hourly'), 'temperature_2m,weather_code,precipitation_probability');
    assert.equal(url.searchParams.get('timezone'), 'Asia/Manila'); assert.equal(url.searchParams.get('latitude'), String(cities.projectCity(1700926).latitude));
    assert.doesNotMatch(url.toString(), /Lot|account|project|address|apikey/);
    assert.equal(options.next.revalidate, 600); assert.equal(options.redirect, 'error'); assert.ok(options.signal);
    return Response.json(payload());
  } });
  const response = await check.run(); assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  const data = await response.json(); assert.equal(data.cityId, 1700926); assert.equal(data.weather.temperature, 29.8);
});

test('commercial credentials stay server-side and provider failure is safely contained', async () => {
  const paid = route({ key: 'private-key', fetch: async url => {
    assert.equal(url.hostname, 'customer-api.open-meteo.com'); assert.equal(url.searchParams.get('apikey'), 'private-key');
    return Response.json(payload());
  } });
  assert.doesNotMatch(await (await paid.run()).text(), /private-key/);
  for (const fetch of [async () => { throw new Error('private-key'); }, async () => new Response('private-key', { status: 429 }), async () => Response.json({})]) {
    const response = await route({ key: 'private-key', fetch }).run();
    assert.equal(response.status, 503); assert.doesNotMatch(await response.text(), /private-key/);
  }
});

test('hourly forecasts start after the current reading and cross midnight in Manila', () => {
  const source = payload();
  source.current.time = '2026-11-28T23:45';
  const parsed = model.parseWeather(source);
  assert.equal(parsed.hours.length, 24);
  assert.equal(parsed.hours[0].time, '2026-11-29T00:00');
  assert.equal(parsed.hours.at(-1).time, '2026-11-29T23:00');
  assert.equal(parsed.hours[0].temperature, 28);
  source.hourly.precipitation_probability[24] = null;
  assert.equal(model.parseWeather(source).hours[0].rainChance, null);
});

test('incomplete or unordered forecasts cannot become a misleading ten-day breakdown', () => {
  const missingDay = payload(); missingDay.daily.time.pop();
  const wrongDate = payload(); wrongDate.daily.time[2] = wrongDate.daily.time[1];
  const reversedRange = payload(); reversedRange.daily.temperature_2m_max[0] = 20;
  const missingHour = payload(); missingHour.hourly.temperature_2m[15] = null;
  const repeatedHour = payload(); repeatedHour.hourly.time[16] = repeatedHour.hourly.time[15];
  const missingHourly = payload(); delete missingHourly.hourly;
  const invalidDate = payload(); invalidDate.current.time = '2026-99-28T14:15';
  for (const source of [missingDay, wrongDate, reversedRange, missingHour, repeatedHour, missingHourly, invalidDate]) {
    assert.equal(model.parseWeather(source), null);
  }
});
