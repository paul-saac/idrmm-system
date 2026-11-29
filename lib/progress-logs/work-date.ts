import { countWorkingDays, toLocalDate, type WorkingDays, type Holidays } from "@/lib/task-progress/calculate";

/** Work dates describe when work happened, never when it was submitted. */
export function workDateError(date: string, today: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < "1980-01-01" || date > "2100-12-31"
    || !Number.isFinite(Date.parse(`${date}T00:00:00Z`))
    || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) return "Choose a valid work date.";
  if (date > today) return "Work dates cannot be in the future.";
  return null;
}

/** The task calendar, not the number of saved logs, determines its work-day label. */
export function taskLogDayLabel(
  name: string,
  plannedStart: string | null,
  workDate: string,
  workingDays: WorkingDays,
  holidays: Holidays,
): string {
  if (!plannedStart || workDateError(plannedStart, "2100-12-31") || workDateError(workDate, "2100-12-31")) return name;
  if (workDate < plannedStart) return `${name} · Before planned start`;
  const day = countWorkingDays(toLocalDate(plannedStart), toLocalDate(workDate), workingDays, new Set(holidays));
  return day > 0 ? `Day ${day} - ${name}` : `${name} · Non-working day`;
}
