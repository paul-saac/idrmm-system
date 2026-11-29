import { isScheduleDate } from "@/lib/cost-estimate/schedule-dates";

/** The project start anchors planning. The management target is optional. */
export function projectScheduleInputError(start: string | null, target: string | null): string | null {
  if (!isScheduleDate(start)) return "Enter a valid project start date.";
  if (target && !isScheduleDate(target)) return "Enter a valid target completion date or leave it blank.";
  if (target && target < start) return "Target completion cannot be before the project start date.";
  return null;
}
