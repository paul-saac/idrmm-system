import { requireProjectAccess } from "@/lib/auth/project-access";
import { createClient } from "@/lib/supabase/server";
import { projectCity } from "@/lib/projects/cities";
import { parseWeather } from "@/lib/weather/model";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const projectId = Number(id);
  if (!Number.isSafeInteger(projectId) || projectId <= 0) return Response.json({ error: "Invalid project." }, { status: 400, headers });
  if (!await requireProjectAccess(projectId, "view")) return Response.json({ error: "Access denied." }, { status: 403, headers });
  const supabase = await createClient();
  const { data, error } = await supabase.from("projects").select("location_city_id").eq("id", projectId).maybeSingle();
  if (error) return Response.json({ error: "Weather location could not be loaded. Please try again." }, { status: 503, headers });
  if (!data) return Response.json({ error: "Project not found." }, { status: 404, headers });
  const city = projectCity(data.location_city_id);
  if (!city) return Response.json({ weather: null }, { headers });
  // Only area coordinates leave the server. No project names, street addresses,
  // account details, progress entries or schedules are sent to the provider.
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
    return Response.json({ weather, cityId: city.id, city: city.name, area: city.area }, { headers });
  } catch {
    // Do not return provider diagnostics or a customer API key.
    return Response.json({ error: "Weather is temporarily unavailable. Please try again shortly." }, { status: 503, headers });
  }
}
