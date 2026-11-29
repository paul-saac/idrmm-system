export type WeatherDay = { date: string; code: number; high: number; low: number; rainChance: number | null };
export type WeatherHour = { time: string; code: number; temperature: number; rainChance: number | null };
export type ProjectWeather = {
  asOf: string; temperature: number; humidity: number | null; wind: number | null;
  code: number; days: WeatherDay[]; hours: WeatherHour[];
};

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const percentage = (value: unknown): number | null => finite(value) && value >= 0 && value <= 100 ? value : null;

/** Reject incomplete responses rather than presenting missing readings as zero. */
export function parseWeather(payload: unknown): ProjectWeather | null {
  if (!payload || typeof payload !== "object") return null;
  const { current, daily, hourly, timezone } = payload as Record<string, unknown>;
  if (timezone !== "Asia/Manila" || !current || typeof current !== "object" || !daily || typeof daily !== "object" || !hourly || typeof hourly !== "object") return null;
  const c = current as Record<string, unknown>, d = daily as Record<string, unknown>, h = hourly as Record<string, unknown>;
  if (typeof c.time !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(c.time) || !finite(c.temperature_2m) || !finite(c.weather_code)) return null;
  const currentTime = new Date(`${c.time}Z`);
  if (!Number.isFinite(currentTime.getTime()) || currentTime.toISOString().slice(0, 16) !== c.time) return null;
  const times = d.time, codes = d.weather_code, highs = d.temperature_2m_max, lows = d.temperature_2m_min, chances = d.precipitation_probability_max;
  if (![times, codes, highs, lows, chances].every(Array.isArray)) return null;
  const days: WeatherDay[] = [];
  for (let i = 0; i < (times as unknown[]).length && i < 10; i++) {
    const date = (times as unknown[])[i], code = (codes as unknown[])[i];
    const high = (highs as unknown[])[i], low = (lows as unknown[])[i];
    const expectedDate = new Date(`${c.time.slice(0, 10)}T00:00:00Z`);
    expectedDate.setUTCDate(expectedDate.getUTCDate() + i);
    if (typeof date !== "string" || date !== expectedDate.toISOString().slice(0, 10) || !finite(code) || !finite(high) || !finite(low) || high < low) return null;
    days.push({ date, code, high, low, rainChance: percentage((chances as unknown[])[i]) });
  }
  if (days.length !== 10) return null;
  if (![h.time, h.weather_code, h.temperature_2m, h.precipitation_probability].every(Array.isArray)) return null;
  const hours: WeatherHour[] = [];
  // Keep the next 24 hourly readings, including tomorrow when opened late at night.
  for (let i = 0; i < (h.time as unknown[]).length && hours.length < 24; i++) {
    const time = (h.time as unknown[])[i];
    if (typeof time !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:00$/.test(time)) return null;
    if (time <= c.time) continue;
    const code = (h.weather_code as unknown[])[i], temperature = (h.temperature_2m as unknown[])[i];
    if (!finite(code) || !finite(temperature) || (hours.length && time <= hours[hours.length - 1].time)) return null;
    hours.push({ time, code, temperature, rainChance: percentage((h.precipitation_probability as unknown[])[i]) });
  }
  if (hours.length !== 24) return null;
  return { asOf: c.time, temperature: c.temperature_2m, code: c.weather_code,
    humidity: percentage(c.relative_humidity_2m), wind: finite(c.wind_speed_10m) && c.wind_speed_10m >= 0 ? c.wind_speed_10m : null, days, hours };
}

export function weatherDescription(code: number): string {
  if (code === 0) return "Clear sky";
  if (code === 1) return "Mostly clear";
  if (code === 2) return "Partly cloudy";
  if (code === 3) return "Overcast";
  if ([45, 48].includes(code)) return "Fog";
  if ([51, 53, 55, 56, 57].includes(code)) return "Drizzle";
  if (code === 61 || code === 80) return "Light rain";
  if (code === 63 || code === 81) return "Rain";
  if ([65, 66, 67, 82].includes(code)) return "Heavy rain";
  if ([71, 73, 75, 77, 85, 86].includes(code)) return "Snow";
  if ([95, 96, 99].includes(code)) return "Thunderstorms";
  return "Weather conditions unavailable";
}
