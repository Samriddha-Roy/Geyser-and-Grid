import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import { SlotBookingSchema, type WingSlotStatus } from "@shared/index";
import { getDynamoDocClient } from "./clients";

const TIME_SLOT_REGEX = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

const WINDOW_START_MINUTES = 6 * 60 + 30;
const WINDOW_END_MINUTES = 9 * 60;

export const WING_CONFIG_SK = "CONFIG";
export const BOOKING_METADATA_SK = "METADATA";

export const SlotUsageRecordSchema = z.object({
  wingId: z.string(),
  slotKey: z.string().optional(),
  slotDate: z.string(),
  timeSlot: z.string(),
  activeWatts: z.number().int().nonnegative(),
  bookingCount: z.number().int().nonnegative(),
});

export type SlotUsageRecord = z.infer<typeof SlotUsageRecordSchema>;

export const StoredBookingSchema = SlotBookingSchema.extend({
  slotDate: z.string().optional(),
  slotKey: z.string().optional(),
});

export type StoredBooking = z.infer<typeof StoredBookingSchema>;

export interface ParsedTimeSlot {
  startTime: string;
  endTime: string;
  startMinutes: number;
  endMinutes: number;
}

export function getAppTimezone(): string {
  return process.env.APP_TIMEZONE || "Asia/Kolkata";
}

export function getTodayDateString(
  timezone: string = getAppTimezone(),
  now: Date = new Date()
): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function formatLocalIsoTimestamp(
  date: Date,
  timezone: string = getAppTimezone()
): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);

  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "00";

  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${get("year")}-${get("month")}-${get("day")}T${hour}:${get("minute")}:${get("second")}`;
}

export function buildSlotKey(slotDate: string, timeSlot: string): string {
  return `${slotDate}#${timeSlot}`;
}

export function wingPk(wingId: string): string {
  return `WING#${wingId}`;
}

export function slotUsageDatePrefix(slotDate: string): string {
  return `SLOT#${slotDate}#`;
}

export function slotUsageSk(slotDate: string, timeSlot: string): string {
  return `${slotUsageDatePrefix(slotDate)}${timeSlot}`;
}

export function bookingPk(bookingId: string): string {
  return `BOOKING#${bookingId}`;
}

export function waitlistPk(wingId: string, timeSlot: string): string {
  return `WAITLIST#${wingId}#${timeSlot}`;
}

export function waitlistSk(createdAt: string, waitlistId: string): string {
  return `${createdAt}#${waitlistId}`;
}

export async function queryWingDailySlots(
  tableName: string,
  wingId: string,
  slotDate: string
): Promise<SlotUsageRecord[]> {
  const ddb = getDynamoDocClient();
  const items: SlotUsageRecord[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;

  do {
    const result = await ddb.send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :skPrefix)",
        ExpressionAttributeValues: {
          ":pk": wingPk(wingId),
          ":skPrefix": slotUsageDatePrefix(slotDate),
        },
        ExclusiveStartKey: exclusiveStartKey,
      })
    );

    for (const item of result.Items ?? []) {
      items.push(SlotUsageRecordSchema.parse(item));
    }
    exclusiveStartKey = result.LastEvaluatedKey;
  } while (exclusiveStartKey);

  return items;
}

function formatMinutes(totalMinutes: number): string {
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
}

export function generateDailyTimeSlots(slotDurationMinutes = 15): string[] {
  const duration = Math.max(5, slotDurationMinutes);
  const slots: string[] = [];
  for (
    let start = WINDOW_START_MINUTES;
    start + duration <= WINDOW_END_MINUTES;
    start += duration
  ) {
    slots.push(`${formatMinutes(start)}-${formatMinutes(start + duration)}`);
  }
  return slots;
}

export function parseTimeSlot(timeSlot: string): ParsedTimeSlot | null {
  const match = TIME_SLOT_REGEX.exec(timeSlot);
  if (!match) return null;

  const startMinutes = Number(match[1]) * 60 + Number(match[2]);
  const endMinutes = Number(match[3]) * 60 + Number(match[4]);
  if (endMinutes <= startMinutes) return null;

  return {
    startTime: `${match[1]}:${match[2]}`,
    endTime: `${match[3]}:${match[4]}`,
    startMinutes,
    endMinutes,
  };
}

/**
 * Clamps past timestamps slightly into the future because EventBridge Scheduler
 * rejects one-time at(...) expressions that lie in the past.
 */
export function buildOneTimeScheduleExpression(
  slotDate: string,
  timeHHMM: string,
  timezone: string = getAppTimezone(),
  now: Date = new Date()
): string {
  const targetLocal = `${slotDate}T${timeHHMM}:00`;
  const nowBufferLocal = formatLocalIsoTimestamp(
    new Date(now.getTime() + 5_000),
    timezone
  );
  const effectiveLocal =
    targetLocal > nowBufferLocal ? targetLocal : nowBufferLocal;
  return `at(${effectiveLocal})`;
}

export function mergeWingSlotStatuses(
  maxWatts: number,
  slotDurationMinutes: number,
  records: readonly SlotUsageRecord[]
): WingSlotStatus[] {
  const byTimeSlot = new Map<string, SlotUsageRecord>();
  for (const record of records) {
    byTimeSlot.set(record.timeSlot, record);
  }

  const canonicalSlots = generateDailyTimeSlots(slotDurationMinutes);
  const slotSet = new Set(canonicalSlots);
  for (const record of records) {
    if (!slotSet.has(record.timeSlot)) {
      canonicalSlots.push(record.timeSlot);
    }
  }

  return canonicalSlots.map((timeSlot) => {
    const rec = byTimeSlot.get(timeSlot);
    const activeWatts = rec?.activeWatts ?? 0;
    const bookingCount = rec?.bookingCount ?? 0;
    return {
      timeSlot,
      activeWatts,
      bookingCount,
      availableWatts: Math.max(0, maxWatts - activeWatts),
    };
  });
}

/**
 * Searches outward from the requested slot by time distance (preferring later
 * slots on ties) to find the closest slot with enough headroom.
 */
export function findNearestOpenSlot(
  slots: readonly WingSlotStatus[],
  requestedTimeSlot: string,
  requiredWatts: number,
  maxWatts: number
): WingSlotStatus | null {
  if (requiredWatts > maxWatts || slots.length === 0) {
    return null;
  }

  const requestedIndex = slots.findIndex(
    (s) => s.timeSlot === requestedTimeSlot
  );

  if (requestedIndex === -1) {
    const parsedRequested = parseTimeSlot(requestedTimeSlot);
    const sorted = [...slots].sort((a, b) => {
      if (!parsedRequested) return 0;
      const pa = parseTimeSlot(a.timeSlot);
      const pb = parseTimeSlot(b.timeSlot);
      const da = pa
        ? Math.abs(pa.startMinutes - parsedRequested.startMinutes)
        : Number.MAX_SAFE_INTEGER;
      const db = pb
        ? Math.abs(pb.startMinutes - parsedRequested.startMinutes)
        : Number.MAX_SAFE_INTEGER;
      return da - db;
    });
    return (
      sorted.find((s) => s.activeWatts + requiredWatts <= maxWatts) ?? null
    );
  }

  for (let offset = 1; offset < slots.length; offset++) {
    const later = slots[requestedIndex + offset];
    if (later && later.activeWatts + requiredWatts <= maxWatts) {
      return later;
    }
    const earlier = slots[requestedIndex - offset];
    if (earlier && earlier.activeWatts + requiredWatts <= maxWatts) {
      return earlier;
    }
  }

  return null;
}
