import { projectCity } from "./cities";

export type ProjectCoordinates = { latitude: number; longitude: number };

export function validCoordinates(latitude: unknown, longitude: unknown): boolean {
  return typeof latitude === "number" && Number.isFinite(latitude) && latitude >= -90 && latitude <= 90 &&
    typeof longitude === "number" && Number.isFinite(longitude) && longitude >= -180 && longitude <= 180;
}

/** An omitted field preserves existing coordinates for older callers. Two blanks clear the pin. */
export function projectCoordinateInput(data: FormData): {
  provided: boolean; coordinates: ProjectCoordinates | null; error: string | null; cityId?: number | null;
} {
  // The current form submits only a known city ID. Derive coordinates on the
  // server rather than trusting hidden coordinates or guessing from street text.
  if (data.has("locationCityId")) {
    const raw = String(data.get("locationCityId") ?? "").trim();
    if (!raw) return { provided: true, coordinates: null, cityId: null, error: null };
    const city = projectCity(Number(raw));
    if (!city) return { provided: true, coordinates: null, error: "Select a city or municipality from the list." };
    return { provided: true, cityId: city.id, coordinates: { latitude: city.latitude, longitude: city.longitude }, error: null };
  }
  const provided = data.has("locationLatitude") || data.has("locationLongitude");
  const latitude = String(data.get("locationLatitude") ?? "").trim();
  const longitude = String(data.get("locationLongitude") ?? "").trim();
  if (!latitude && !longitude) return { provided, coordinates: null, error: null };
  if (!latitude || !longitude || !validCoordinates(Number(latitude), Number(longitude))) {
    return { provided, coordinates: null, error: "Choose a valid project location." };
  }
  if (!String(data.get("location") ?? "").trim()) {
    return { provided, coordinates: null, error: "Enter the address for the selected project location." };
  }
  return { provided, coordinates: { latitude: Number(latitude), longitude: Number(longitude) }, error: null };
}
