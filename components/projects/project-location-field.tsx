"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronDown, Search, X } from "lucide-react";
import { PHILIPPINE_CITIES, cityLabel, projectCity } from "@/lib/projects/cities";

const inputClass = "h-[38px] w-full rounded border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 outline-none placeholder:text-zinc-400 focus:border-zinc-400 focus:ring-2 focus:ring-zinc-200";

export function ProjectLocationField({ id, defaultAddress = "", cityId }: {
  id: string; defaultAddress?: string; cityId?: number | null;
}) {
  const [address, setAddress] = useState(defaultAddress);
  const [selectedId, setSelectedId] = useState<number | null>(cityId ?? null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const listId = useId();
  const city = projectCity(selectedId);
  const results = useMemo(() => {
    const normalize = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase();
    const words = normalize(query).trim().split(/[\s,.-]+/).filter(Boolean);
    return PHILIPPINE_CITIES.filter(item => {
      const tokens = normalize(cityLabel(item)).split(/[\s,.-]+/);
      return words.every(word => tokens.some(token => token.startsWith(word)));
    });
  }, [query]);

  useEffect(() => {
    const form = wrapper.current?.closest("form");
    const reset = () => { setAddress(defaultAddress); setSelectedId(cityId ?? null); setOpen(false); setQuery(""); };
    form?.addEventListener("reset", reset);
    return () => form?.removeEventListener("reset", reset);
  }, [defaultAddress, cityId]);
  useEffect(() => {
    if (!open) return;
    search.current?.focus();
    const outside = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  useEffect(() => {
    if (open) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active, listId, open]);

  function choose(next: number) {
    setSelectedId(next); setOpen(false); setQuery(""); trigger.current?.focus();
  }

  return <div ref={wrapper} className="flex flex-col gap-3 sm:col-span-2">
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-zinc-900">Project address</label>
      <input id={id} name="location" value={address} autoComplete="off" className={inputClass}
        onChange={event => setAddress(event.target.value)} />
    </div>
    <div className="relative flex flex-col gap-1.5">
      <label id={`${id}-city-label`} className="text-sm font-medium text-zinc-900">City / Municipality</label>
      <input type="hidden" name="locationCityId" value={city?.id ?? ""} />
      <div className="relative">
        <button ref={trigger} type="button" role="combobox" aria-labelledby={`${id}-city-label`}
          aria-controls={listId} aria-expanded={open} aria-haspopup="listbox"
          onClick={() => { setOpen(!open); setQuery(""); setActive(0); }}
          className={`${inputClass.replace("text-zinc-900", "")} flex items-center text-left pr-16 ${city ? "text-zinc-900" : "text-zinc-400"}`}>
          <span className="truncate">{city ? cityLabel(city) : "Select city or municipality"}</span>
          <ChevronDown aria-hidden className="absolute right-3 top-1/2 size-4 -translate-y-1/2 text-zinc-400" />
        </button>
        {city && <button type="button" aria-label="Clear city or municipality" onClick={() => setSelectedId(null)}
          className="absolute right-8 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center text-zinc-400 hover:text-zinc-700">
          <X className="size-3.5" />
        </button>}
      </div>
      {open && <div className="absolute inset-x-0 top-full z-50 mt-1.5 rounded border border-zinc-200 bg-white shadow-sm"
        onKeyDown={event => {
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault(); setActive(index => Math.max(0, Math.min(results.length - 1, index + (event.key === "ArrowDown" ? 1 : -1))));
          }
          if (event.key === "Enter") { event.preventDefault(); if (results[active]) choose(results[active].id); }
          if (event.key === "Tab") setOpen(false);
        }}>
        <div className="relative border-b border-zinc-200 p-2">
          <Search aria-hidden className="pointer-events-none absolute left-5 top-1/2 size-3.5 -translate-y-1/2 text-zinc-400" />
          <input ref={search} value={query} autoComplete="off" aria-label="Search city or municipality"
            placeholder="Search city, municipality or province..." className={`${inputClass} pl-9`}
            onChange={event => { setQuery(event.target.value); setActive(0); }} />
        </div>
        <div id={listId} role="listbox" aria-labelledby={`${id}-city-label`}
          className="max-h-56 overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {results.map((item, index) => <button key={item.id} id={`${listId}-${index}`} type="button" role="option"
            aria-selected={item.id === selectedId} tabIndex={-1} onClick={() => choose(item.id)}
            className={`block w-full px-3 py-2 text-left text-sm text-zinc-700 hover:bg-zinc-100 ${index === active || item.id === selectedId ? "bg-zinc-100" : ""}`}>
            {cityLabel(item)}
          </button>)}
          {results.length === 0 && <p className="px-3 py-3 text-xs text-zinc-500">No matching city or municipality.</p>}
        </div>
        <div className="border-t border-zinc-100 px-3 py-1.5 text-[10px] text-zinc-400">Locations: <a href="https://www.geonames.org/" target="_blank" rel="noreferrer" className="underline">GeoNames</a> · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer" className="underline">CC BY 4.0</a></div>
      </div>}
      <p className="text-xs text-zinc-400">Used for city-level weather information.</p>
    </div>
  </div>;
}
