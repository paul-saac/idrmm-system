import { requireProjectAccess } from "@/lib/auth/project-access";
import { createClient } from "@/lib/supabase/server";
import { projectCity } from "@/lib/projects/cities";
import { cityWeatherResponse, weatherHeaders as headers } from "@/lib/weather/response";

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
  return cityWeatherResponse(city);
}
