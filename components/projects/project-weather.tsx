"use client";

import { useEffect, useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, Clock3, CloudSun, CloudLightning, Cloud, Sun, RefreshCw, Info } from "lucide-react";
import { Modal, ModalHeaderActions } from "@/components/ui/modal";
import { projectCity } from "@/lib/projects/cities";
import { weatherDescription, type ProjectWeather as Weather } from "@/lib/weather/model";

function WeatherIcon({ code, className }: { code: number; className?: string }) {
  const rainy = [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82].includes(code);
  if (rainy || [1, 2, 3, 45, 48].includes(code)) {
    return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path transform={rainy ? undefined : "translate(0 4)"} d="M15.5 13.5H5.8a3.8 3.8 0 1 1 .4-7.6 5.8 5.8 0 0 1 11.4 0h.6a3.8 3.8 0 0 1 .5 7.6" />
      {rainy && <path d="m8 16-1.8 4m5.5-4-.7 1.7m4.4-1.7-1.8 4m-3.2 1-.7 1.7" />}
    </svg>;
  }
  const Icon = code >= 95 ? CloudLightning : code === 0 ? Sun : code >= 3 ? Cloud : CloudSun;
  return <Icon aria-hidden className={className} />;
}
const dateAt = (time: string) => new Date(`${time.length === 10 ? `${time}T12:00:00` : time}+08:00`);
const hourLabel = (time: string) => dateAt(time).toLocaleTimeString("en-PH", { timeZone: "Asia/Manila", hour: "numeric" });
const temperature = (value: number) => `${Math.round(value)}°`;

type WeatherProps =
  | { projectId: number; cityId?: number | null; savingProject?: boolean; variant?: "header" }
  | { projectId?: never; cityId: number; savingProject?: never; variant: "dashboard" };

/** Opening the weather panel reuses the forecast already loaded by the card. */
export function ProjectWeather({ projectId, cityId, savingProject = false, variant = "header" }: WeatherProps) {
  const city = projectCity(cityId);
  const selectedCityId = city?.id;
  const dashboard = variant === "dashboard";
  const weatherPath = dashboard ? "/api/dashboard/weather" : `/api/projects/${projectId}/weather`;
  const [state, setState] = useState<{ weather?: Weather; cityId?: number; projectId?: number; error?: string }>({});
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const hourlyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!selectedCityId || savingProject) return;
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      try {
        const response = await fetch(weatherPath, { signal: controller.signal, cache: "no-store" });
        const data = await response.json();
        if (!response.ok || !data.weather || data.cityId !== selectedCityId) throw new Error(data.error || "The weather location has changed. Refresh weather to try again.");
        if (!controller.signal.aborted) setState({ weather: data.weather, cityId: selectedCityId, projectId });
      } catch (failure) {
        if (!controller.signal.aborted) setState({ error: failure instanceof Error ? failure.message : "Weather is temporarily unavailable.", cityId: selectedCityId, projectId });
      } finally { if (!controller.signal.aborted) setLoading(false); }
    }
    void load();
    return () => controller.abort();
  }, [projectId, selectedCityId, weatherPath, attempt, savingProject]);
  const matching = state.cityId === selectedCityId && state.projectId === projectId;
  const weather = matching ? state.weather : undefined;
  const today = weather?.days[0];
  const message = !city ? "Select a city in Edit project." : savingProject ? "Updating location..." : matching && state.error ? state.error : "Loading weather...";
  const minimum = weather ? Math.min(...weather.days.map(day => day.low)) : 0;
  const maximum = weather ? Math.max(...weather.days.map(day => day.high)) : 0;
  const spread = Math.max(maximum - minimum, 1);
  const scrollHours = (direction: number) => hourlyRef.current?.scrollBy({ left: direction * 240, behavior: "smooth" });

  return <>
    <button type="button" onClick={() => setOpen(true)} aria-label="View weather forecast" aria-haspopup="dialog"
      className={`flex min-w-0 cursor-pointer flex-col justify-center py-4 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-zinc-500 ${dashboard ? "w-full px-5 hover:bg-zinc-50" : "px-4 hover:bg-zinc-300/30 sm:px-6 xl:px-8"}`}>
      <span className="text-xs font-medium tracking-wider text-zinc-500 uppercase">{dashboard && city ? city.name : "Today's weather"}</span>
      <span className="mt-1.5 flex min-w-0 items-center gap-2 text-lg leading-7 font-semibold text-zinc-900">
        {weather ? <><WeatherIcon code={weather.code} className="size-5 shrink-0 text-zinc-600" />{temperature(weather.temperature)}C</>
          : <span className="text-zinc-500">{!city ? "Location not set" : matching && state.error ? "Unavailable" : "Loading..."}</span>}
        <Info aria-hidden className="size-3.5 shrink-0 text-zinc-400" />
      </span>
      <span className="mt-1 text-xs leading-relaxed text-zinc-500">{weather ? weatherDescription(weather.code) : !city ? "Choose a city to view weather" : "View forecast details"}</span>
      {dashboard && today && <span className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs tabular-nums text-zinc-600">
        <span>High {temperature(today.high)}C</span>
        <span>Low {temperature(today.low)}C</span>
        {today.rainChance != null && <span>Rain chance {today.rainChance}%</span>}
      </span>}
    </button>
    <Modal open={open} onClose={() => setOpen(false)} title="Weather forecast" description={city?.name} icon={<CloudSun className="size-5" />}>
      <ModalHeaderActions>
        {city && <button type="button" aria-label="Refresh weather" title="Refresh weather" disabled={loading || savingProject}
          onClick={() => setAttempt(value => value + 1)} className="flex size-7 shrink-0 items-center justify-center text-zinc-400 hover:text-zinc-700 disabled:opacity-50">
          <RefreshCw aria-hidden className={`size-4 ${loading ? "animate-spin" : ""}`} />
        </button>}
      </ModalHeaderActions>
      {weather ? <div className="space-y-5 text-sm text-zinc-700">
        <div className="text-center">
          <p className="text-sm text-zinc-500">{city?.name}</p>
          <div className="mt-2 flex items-center justify-center gap-3">
            <WeatherIcon code={weather.code} className="size-9 text-zinc-600" />
            <p className="text-4xl font-semibold text-zinc-900">{temperature(weather.temperature)}C</p>
          </div>
          <p className="mt-2">{weatherDescription(weather.code)}</p>
          <p className="mt-1 text-xs text-zinc-500">High {temperature(weather.days[0].high)} · Low {temperature(weather.days[0].low)}</p>
          <p className="mt-2 text-xs text-zinc-500">Humidity {weather.humidity == null ? "—" : `${weather.humidity}%`} · Wind {weather.wind == null ? "—" : `${Math.round(weather.wind)} km/h`}</p>
        </div>
        <section aria-label="Hourly forecast" className="min-w-0 overflow-hidden rounded border border-zinc-200">
          <div className="flex items-center justify-between border-b border-zinc-200 bg-zinc-50 px-4 py-3">
            <h3 className="flex items-center gap-2 text-xs font-semibold"><Clock3 aria-hidden className="size-3.5 text-zinc-400" />Hourly forecast</h3>
            <div className="flex gap-2">
              <button type="button" aria-label="Previous forecast hours" onClick={() => scrollHours(-1)} className="text-zinc-400 hover:text-zinc-700"><ChevronLeft className="size-4" /></button>
              <button type="button" aria-label="Next forecast hours" onClick={() => scrollHours(1)} className="text-zinc-400 hover:text-zinc-700"><ChevronRight className="size-4" /></button>
            </div>
          </div>
          <div ref={hourlyRef} tabIndex={0} aria-label="Scroll hourly forecast" className="flex touch-pan-x gap-1 overflow-x-auto overscroll-x-contain px-2 py-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-zinc-400">
            {[{ time: weather.asOf, temperature: weather.temperature, code: weather.code, rainChance: null }, ...weather.hours].map((hour, index) => <div key={hour.time} className="flex w-[72px] shrink-0 flex-col items-center gap-3 text-center">
              <span className="text-xs text-zinc-500">{index === 0 ? "Now" : hourLabel(hour.time)}</span>
              <span title={weatherDescription(hour.code)}><WeatherIcon code={hour.code} className="size-6 text-zinc-600" /></span>
              <span className="text-lg font-semibold text-zinc-900">{temperature(hour.temperature)}</span>
              <span className="min-h-4 text-[11px] text-sky-700" title="Chance of rain">{hour.rainChance == null ? "—" : `${hour.rainChance}%`}</span>
            </div>)}
          </div>
        </section>
        <section aria-label="10-day forecast" className="rounded border border-zinc-200">
          <h3 className="flex items-center gap-2 border-b border-zinc-200 bg-zinc-50 px-4 py-3 text-xs font-semibold"><CalendarDays aria-hidden className="size-3.5 text-zinc-400" />10-day forecast</h3>
          <div className="divide-y divide-zinc-100 px-4">
            {weather.days.map((day, index) => <div key={day.date} className="grid grid-cols-[60px_48px_1fr] items-center gap-3 py-3 sm:grid-cols-[80px_64px_1fr]">
              <span className="text-xs font-medium text-zinc-700" title={day.date}>{index === 0 ? "Today" : dateAt(day.date).toLocaleDateString("en-PH", { timeZone: "Asia/Manila", weekday: "short" })}</span>
              <div className="flex flex-col items-center gap-1" title={weatherDescription(day.code)}>
                <WeatherIcon code={day.code} className="size-5 text-zinc-600" />
                <span className="text-[10px] text-sky-700" title="Chance of rain">{day.rainChance == null ? "—" : `${day.rainChance}%`}</span>
              </div>
              <div className="flex min-w-0 items-center gap-2.5 text-sm tabular-nums" aria-label={`Low ${temperature(day.low)}C, high ${temperature(day.high)}C`}>
                <span className="w-7 shrink-0 text-right text-zinc-400">{temperature(day.low)}</span>
                <span aria-hidden className="relative h-1.5 min-w-0 flex-1 overflow-hidden rounded-xs bg-zinc-100">
                  <span className="absolute inset-y-0 min-w-1 rounded-xs bg-gradient-to-r from-amber-300 to-orange-500" style={{ left: `${(day.low - minimum) / spread * 100}%`, width: `${Math.max((day.high - day.low) / spread * 100, 1)}%` }} />
                </span>
                <span className="w-7 shrink-0 text-right font-medium text-zinc-900">{temperature(day.high)}</span>
              </div>
            </div>)}
          </div>
        </section>
        <div className="space-y-1.5 text-[11px] leading-relaxed text-zinc-400">
          <p>City-level forecast · Updated {dateAt(weather.asOf).toLocaleString("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}{loading ? " · Refreshing..." : ""}</p>
          <p>Weather supports site decisions. It does not change task schedules or delay risk.</p>
          <a href="https://open-meteo.com/" target="_blank" rel="noreferrer" className="underline">Weather data by Open-Meteo</a>
        </div>
      </div> : <p role="status" className="text-sm leading-relaxed text-zinc-500">{message}</p>}
    </Modal>
  </>;
}
