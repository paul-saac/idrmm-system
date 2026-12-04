import { ProjectWeather } from "@/components/projects/project-weather";
import { MARIKINA_CITY_ID } from "@/lib/projects/cities";

export function WeatherQuickView() {
  return (
    <section className="min-w-0 overflow-hidden rounded border border-zinc-200 bg-white">
      <h2 className="border-b border-zinc-200 px-5 py-4 text-sm font-semibold text-zinc-900">Weather Today</h2>
      <ProjectWeather cityId={MARIKINA_CITY_ID} variant="dashboard" />
    </section>
  );
}
