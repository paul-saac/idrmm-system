import { getSessionProfile } from "@/lib/auth/session";
import { isAdminRole } from "@/lib/auth/roles";
import { MARIKINA_CITY_ID, projectCity } from "@/lib/projects/cities";
import { cityWeatherResponse, weatherHeaders as headers } from "@/lib/weather/response";

export async function GET() {
  const profile = await getSessionProfile();
  if (!isAdminRole(profile?.role)) return Response.json({ error: "Access denied." }, { status: 403, headers });

  const city = projectCity(MARIKINA_CITY_ID);
  if (!city) return Response.json({ error: "Weather location could not be loaded." }, { status: 503, headers });
  return cityWeatherResponse(city);
}
