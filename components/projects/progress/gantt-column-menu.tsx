"use client";

import { useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";

export function GanttColumnMenu<T extends string>({ columns, hidden, onToggle }: {
  columns: readonly { id: T; label: string; group: string; disabled?: boolean }[];
  hidden: ReadonlySet<T>;
  onToggle: (id: T) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const groups = new Map<string, typeof columns[number][]>();
  for (const column of columns) {
    const entries = groups.get(column.group) ?? [];
    entries.push(column);
    groups.set(column.group, entries);
  }
  function close() { setOpen(false); trigger.current?.focus(); }
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => { if (!ref.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener("mousedown", outside); document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("mousedown", outside); document.removeEventListener("keydown", escape); };
  }, [open]);
  return <div ref={ref} className="relative">
    <button ref={trigger} type="button" aria-label="Show/hide columns" title="Columns" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => setOpen(value => !value)}
      className="flex size-8 cursor-pointer items-center justify-center rounded-[2px] text-zinc-700 transition hover:bg-zinc-200 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-400">
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="size-4">
        <rect x="3" y="3" width="9" height="18" rx="0.5" />
        <path d="M3 12h9" />
        <path d="M14 3h6a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1h-6M14 12h7" className="text-zinc-400" />
      </svg>
    </button>
    {open && <div id={id} role="dialog" aria-label="Show/hide columns" className="absolute top-full left-0 z-30 mt-1.5 w-72 rounded border border-zinc-200 bg-white text-zinc-700 shadow-lg">
      <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3">
        <span className="text-xs font-semibold">Show/hide columns</span>
        <button type="button" aria-label="Close columns" onClick={close} className="flex size-5 cursor-pointer items-center justify-center text-zinc-400 hover:text-zinc-700"><X className="size-4" /></button>
      </div>
      <div className="max-h-80 overflow-y-auto py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {Array.from(groups, ([group, entries]) => <div key={group} role="group" aria-label={group} className="border-t border-zinc-200 py-1 first:border-t-0 first:pt-0">
          <div className="px-4 pt-2 pb-1 text-[10px] font-semibold tracking-wide text-zinc-400 uppercase">{group}</div>
          {entries.map(column => <label key={column.id} className={`flex items-center gap-2 px-4 py-2 text-xs ${column.disabled ? "cursor-not-allowed text-zinc-400" : "cursor-pointer text-zinc-500 hover:bg-zinc-50"}`}>
          <span className="relative inline-flex h-[14px] w-[14px] shrink-0 items-center justify-center">
            <input type="checkbox" checked={!hidden.has(column.id)} disabled={column.disabled} onChange={() => onToggle(column.id)}
              className="peer m-0 block h-[14px] w-[14px] shrink-0 cursor-pointer appearance-none rounded-[2px] border border-zinc-300 bg-white p-0 checked:border-zinc-900 focus-visible:ring-2 focus-visible:ring-zinc-200 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50" />
            <span aria-hidden="true" className="pointer-events-none absolute left-[4px] top-[4px] block h-[6px] w-[6px] rounded-[1px] bg-zinc-900 opacity-0 peer-checked:opacity-100" />
          </span>
          {column.label}
          </label>)}
        </div>)}
      </div>
    </div>}
  </div>;
}
