import dataset from "./philippine-cities.json";

/** Representative city/municipality coordinates from GeoNames, CC BY 4.0. */
export const PHILIPPINE_CITIES = dataset.locations;
export const MARIKINA_CITY_ID = 1700926;
export type PhilippineCity = (typeof PHILIPPINE_CITIES)[number];
const byId = new Map(PHILIPPINE_CITIES.map(city => [city.id, city]));

export function projectCity(id: unknown): PhilippineCity | null {
  if (typeof id !== "number" || !Number.isSafeInteger(id)) return null;
  return byId.get(id) ?? null;
}

export function cityLabel(city: PhilippineCity): string {
  return `${city.name}, ${city.area}`;
}
