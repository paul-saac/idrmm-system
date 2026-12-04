import "server-only";
import type { PhilippineCity } from "@/lib/projects/cities";
import { parseWeather } from "./model";

export const weatherHeaders = { "Cache-Control": "private, no-store" };

export async function cityWeatherResponse(city: PhilippineCity): Promise<Response> {
  // Send the provider only the area's coordinates and forecast options.
  const key = process.env.OPEN_METEO_API_KEY?.trim();
  const url = new URL(key ? "https://customer-api.open-meteo.com/v1/forecast" : "https://api.open-meteo.com/v1/forecast");
  url.search = new URLSearchParams({
    latitude: String(city.latitude), longitude: String(city.longitude), timezone: "Asia/Manila", forecast_days: "10",
    current: "temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m",
    hourly: "temperature_2m,weather_code,precipitation_probability",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
  }).toString();
  if (key) url.searchParams.set("apikey", key);
  try {
    const response = await fetch(url, { next: { revalidate: 600 }, redirect: "error", signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error("Weather unavailable");
    const weather = parseWeather(await response.json());
    if (!weather) throw new Error("Incomplete weather response");
    return Response.json({ weather, cityId: city.id, city: city.name, area: city.area }, { headers: weatherHeaders });
  } catch {
    // Keep provider diagnostics and credentials server-side.
    return Response.json({ error: "Weather is temporarily unavailable. Please try again shortly." }, { status: 503, headers: weatherHeaders });
  }
}
