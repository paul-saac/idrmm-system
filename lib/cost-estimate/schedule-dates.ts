export function isScheduleDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
    && date.getUTCFullYear() >= 1980 && date.getUTCFullYear() <= 2100;
}

export function shiftScheduleDate(value: string, days: number) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Returns `dateIso` if it is a working day (in `workingDays` ISO 1=Mon..7=Sun
 * and not in `holidays`), otherwise advances forward to the next working day. */
export function nextWorkingDayOnOrAfter(
  dateIso: string,
  workingDays: readonly number[],
  holidays: readonly string[]
): string {
  if (!isScheduleDate(dateIso) || workingDays.length === 0) return dateIso;
  const weekdays = new Set(workingDays);
  const holidaySet = new Set(holidays);
  const DAY = 86_400_000;
  let value = Date.parse(`${dateIso}T00:00:00Z`) / DAY;
  for (let i = 0; i < 3660; i++, value++) {
    const iso = new Date(value * DAY).toISOString().slice(0, 10);
    const isoWeekday = new Date(value * DAY).getUTCDay() || 7;
    if (weekdays.has(isoWeekday) && !holidaySet.has(iso)) {
      return isScheduleDate(iso) ? iso : dateIso;
    }
  }
  return dateIso;
}

export type ScheduleDateChange = {
  /** Preview-only descendants. The server recalculates these from current links. */
  automatic?: boolean;
  kind: "category" | "task";
  id: number;
  start: string;
  end: string;
  previousStart: string | null;
  previousEnd: string | null;
};
