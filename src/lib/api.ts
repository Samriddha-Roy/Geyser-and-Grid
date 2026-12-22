import { z } from "zod";
import {
  ApiErrorResponseSchema,
  BookSlotResponseSchema,
  BookingResponseSchema,
  BookingsListResponseSchema,
  CreateSlotBookingSchema,
  CreateWaitlistEntrySchema,
  ResetResponseSchema,
  SkipSlotResponseSchema,
  SlotBookingSchema,
  SlotConflictDetailsSchema,
  UpdateSlotBookingStatusSchema,
  WaitlistEntryResponseSchema,
  WaitlistEntrySchema,
  WaitlistListResponseSchema,
  WingConfigResponseSchema,
  WingConfigSchema,
  WingsListResponseSchema,
  type BookingStatus,
  type CreateSlotBooking,
  type CreateWaitlistEntry,
  type SlotBooking,
  type SlotConflictDetails,
  type WaitlistEntry,
  type WingConfig,
} from "@shared/index";
import {
  calculateSlotWatts,
  createSeedBookings,
  createSeedWaitlist,
  createSeedWings,
} from "@/lib/constants";

const API_BASE_URL = (
  process.env.NEXT_PUBLIC_API_URL ||
  process.env.NEXT_PUBLIC_API_BASE_URL ||
  ""
).replace(/\/+$/, "");

const MOCK_STORAGE_KEY = "geyser_grid_mock_state_v1";
const LIVE_SYNC_CHANNEL = "geyser_grid_live_sync_v1";
const LIVE_POLL_INTERVAL_MS = 3000;

const GridStateSnapshotSchema = z.object({
  wings: z.array(WingConfigSchema),
  bookings: z.array(SlotBookingSchema),
  waitlist: z.array(WaitlistEntrySchema),
});

export type GridStateSnapshot = z.infer<typeof GridStateSnapshotSchema>;

export interface SkipBookingResult {
  booking: SlotBooking;
  poppedWaitlistEntry: WaitlistEntry | null;
  notificationMessageId: string | null;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: unknown;

  constructor(
    message: string,
    status: number,
    code?: string,
    details?: unknown
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export class ApiConflictError extends ApiError {
  readonly conflictDetails?: SlotConflictDetails;

  constructor(
    message: string,
    code?: string,
    conflictDetails?: SlotConflictDetails,
    rawDetails?: unknown
  ) {
    super(message, 409, code, rawDetails);
    this.name = "ApiConflictError";
    this.conflictDetails = conflictDetails;
  }
}

export function isMockMode(): boolean {
  return API_BASE_URL.length === 0;
}

const listeners = new Set<() => void>();
let memoryState: GridStateSnapshot | null = null;

function buildDefaultState(): GridStateSnapshot {
  return {
    wings: createSeedWings(),
    bookings: createSeedBookings(),
    waitlist: createSeedWaitlist(),
  };
}

function loadMockState(): GridStateSnapshot {
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(MOCK_STORAGE_KEY);
      if (raw) {
        const parsed = GridStateSnapshotSchema.safeParse(JSON.parse(raw));
        if (parsed.success) {
          memoryState = parsed.data;
          return memoryState;
        }
      }
    } catch {
      // Malformed local storage falls back to fresh seed data.
    }
  }

  if (!memoryState) {
    memoryState = buildDefaultState();
  }
  return memoryState;
}

function saveMockState(nextState: GridStateSnapshot): void {
  memoryState = nextState;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(MOCK_STORAGE_KEY, JSON.stringify(nextState));
    } catch {
      // Storage writes can fail in restricted browser contexts.
    }
  }
  listeners.forEach((listener) => listener());
}

function notifyLiveGridUpdate(): void {
  listeners.forEach((listener) => listener());
  if (typeof window !== "undefined" && "BroadcastChannel" in window) {
    try {
      const channel = new BroadcastChannel(LIVE_SYNC_CHANNEL);
      channel.postMessage({ type: "GRID_UPDATED", at: Date.now() });
      channel.close();
    } catch {
      // BroadcastChannel may be unavailable in restricted contexts.
    }
  }
}

/**
 * Keeps Student (/) and Warden (/warden) views synchronized across tabs via
 * storage events in local mode or BroadcastChannel + polling against the live API.
 */
export function subscribeToGridUpdates(listener: () => void): () => void {
  listeners.add(listener);

  if (typeof window === "undefined") {
    return () => {
      listeners.delete(listener);
    };
  }

  if (isMockMode()) {
    const handleStorage = (event: StorageEvent) => {
      if (event.key === MOCK_STORAGE_KEY) {
        memoryState = null;
        listener();
      }
    };

    window.addEventListener("storage", handleStorage);
    return () => {
      listeners.delete(listener);
      window.removeEventListener("storage", handleStorage);
    };
  }

  let channel: BroadcastChannel | null = null;
  if ("BroadcastChannel" in window) {
    try {
      channel = new BroadcastChannel(LIVE_SYNC_CHANNEL);
      channel.onmessage = () => listener();
    } catch {
      channel = null;
    }
  }

  const pollId = window.setInterval(() => {
    if (document.visibilityState !== "hidden") {
      listener();
    }
  }, LIVE_POLL_INTERVAL_MS);

  return () => {
    listeners.delete(listener);
    channel?.close();
    window.clearInterval(pollId);
  };
}

async function requestJson<T>(
  path: string,
  schema: z.ZodType<T>,
  init?: RequestInit
): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...init?.headers,
    },
    cache: "no-store",
  });

  const rawBody: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const parsedError = ApiErrorResponseSchema.safeParse(rawBody);
    const message = parsedError.success
      ? parsedError.data.error
      : `Request failed (${response.status})`;
    const code = parsedError.success ? parsedError.data.code : undefined;
    const details = parsedError.success ? parsedError.data.details : undefined;

    if (response.status === 409) {
      const conflictDetails = SlotConflictDetailsSchema.safeParse(details);
      throw new ApiConflictError(
        message,
        code,
        conflictDetails.success ? conflictDetails.data : undefined,
        details
      );
    }
    throw new ApiError(message, response.status, code, details);
  }

  return schema.parse(rawBody);
}

export async function getWings(): Promise<WingConfig[]> {
  if (isMockMode()) {
    return loadMockState().wings.map((w) => ({ ...w }));
  }

  const data = await requestJson("/wings", WingsListResponseSchema);
  return data.wings;
}

export async function updateWingConfig(
  wingId: string,
  config: Pick<WingConfig, "maxWatts" | "slotDurationMinutes">
): Promise<WingConfig> {
  const validated = WingConfigSchema.parse({ wingId, ...config });

  if (isMockMode()) {
    const state = loadMockState();
    const exists = state.wings.some((w) => w.wingId === wingId);
    const wings = exists
      ? state.wings.map((w) => (w.wingId === wingId ? validated : w))
      : [...state.wings, validated];
    saveMockState({ ...state, wings });
    return validated;
  }

  const data = await requestJson("/warden/config", WingConfigResponseSchema, {
    method: "PUT",
    body: JSON.stringify(validated),
  });
  notifyLiveGridUpdate();
  return data.wing;
}

export async function getBookings(wingId?: string): Promise<SlotBooking[]> {
  if (isMockMode()) {
    const bookings = loadMockState().bookings;
    return (wingId ? bookings.filter((b) => b.wingId === wingId) : bookings).map(
      (b) => ({ ...b })
    );
  }

  const query = wingId ? `?wingId=${encodeURIComponent(wingId)}` : "";
  const data = await requestJson(
    `/bookings${query}`,
    BookingsListResponseSchema
  );
  return data.bookings;
}

export async function createBooking(
  payload: CreateSlotBooking
): Promise<SlotBooking> {
  const validated = CreateSlotBookingSchema.parse(payload);

  if (isMockMode()) {
    const state = loadMockState();
    const wing = state.wings.find((w) => w.wingId === validated.wingId);
    if (!wing) {
      throw new ApiError(`Wing "${validated.wingId}" not found`, 404, "WING_NOT_FOUND");
    }

    const currentWatts = calculateSlotWatts(
      state.bookings,
      wing.wingId,
      validated.timeSlot
    );

    if (currentWatts + validated.watts > wing.maxWatts) {
      const details: SlotConflictDetails = {
        wingId: wing.wingId,
        timeSlot: validated.timeSlot,
        maxWatts: wing.maxWatts,
        currentWatts,
        requestedWatts: validated.watts,
        suggestWaitlist: true,
      };
      throw new ApiConflictError(
        "Wing power capacity exceeded for this time slot",
        "CAPACITY_EXCEEDED",
        details,
        details
      );
    }

    const booking: SlotBooking = {
      bookingId: `bkg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      ...validated,
      status: "BOOKED",
    };

    saveMockState({
      ...state,
      bookings: [booking, ...state.bookings],
    });
    return booking;
  }

  const data = await requestJson("/book", BookSlotResponseSchema, {
    method: "POST",
    body: JSON.stringify(validated),
  });
  notifyLiveGridUpdate();
  return data.booking;
}

export async function skipBooking(
  bookingId: string
): Promise<SkipBookingResult> {
  if (isMockMode()) {
    const state = loadMockState();
    const target = state.bookings.find((b) => b.bookingId === bookingId);
    if (!target) {
      throw new ApiError(
        `Booking "${bookingId}" not found`,
        404,
        "BOOKING_NOT_FOUND"
      );
    }

    const updated: SlotBooking = { ...target, status: "SKIPPED" };
    const waitingCandidate = state.waitlist.find(
      (w) =>
        w.wingId === target.wingId &&
        w.timeSlot === target.timeSlot &&
        w.status === "WAITING"
    );
    const promotedEntry = waitingCandidate
      ? { ...waitingCandidate, status: "PROMOTED" as const }
      : null;

    saveMockState({
      ...state,
      bookings: state.bookings.map((b) =>
        b.bookingId === bookingId ? updated : b
      ),
      waitlist: promotedEntry
        ? state.waitlist.map((w) =>
            w.waitlistId === promotedEntry.waitlistId ? promotedEntry : w
          )
        : state.waitlist,
    });

    return {
      booking: updated,
      poppedWaitlistEntry: promotedEntry,
      notificationMessageId: null,
    };
  }

  const data = await requestJson("/skip", SkipSlotResponseSchema, {
    method: "POST",
    body: JSON.stringify({ bookingId }),
  });
  notifyLiveGridUpdate();

  return {
    booking: data.booking,
    poppedWaitlistEntry: data.poppedWaitlistEntry,
    notificationMessageId: data.notificationMessageId,
  };
}

export async function updateBookingStatus(
  bookingId: string,
  status: BookingStatus
): Promise<SlotBooking> {
  const validated = UpdateSlotBookingStatusSchema.parse({ status });

  if (validated.status === "SKIPPED") {
    const res = await skipBooking(bookingId);
    return res.booking;
  }

  if (isMockMode()) {
    const state = loadMockState();
    const target = state.bookings.find((b) => b.bookingId === bookingId);
    if (!target) {
      throw new ApiError(
        `Booking "${bookingId}" not found`,
        404,
        "BOOKING_NOT_FOUND"
      );
    }
    const updated: SlotBooking = { ...target, status: validated.status };
    saveMockState({
      ...state,
      bookings: state.bookings.map((b) =>
        b.bookingId === bookingId ? updated : b
      ),
    });
    return updated;
  }

  const data = await requestJson(
    `/bookings/${encodeURIComponent(bookingId)}`,
    BookingResponseSchema,
    {
      method: "PATCH",
      body: JSON.stringify(validated),
    }
  );
  notifyLiveGridUpdate();
  return data.booking;
}

export async function getWaitlist(wingId?: string): Promise<WaitlistEntry[]> {
  if (isMockMode()) {
    const waitlist = loadMockState().waitlist;
    return (wingId ? waitlist.filter((w) => w.wingId === wingId) : waitlist).map(
      (w) => ({ ...w })
    );
  }

  const query = wingId ? `?wingId=${encodeURIComponent(wingId)}` : "";
  const data = await requestJson(
    `/waitlist${query}`,
    WaitlistListResponseSchema
  );
  return data.waitlist;
}

export async function joinWaitlist(
  payload: CreateWaitlistEntry
): Promise<WaitlistEntry> {
  const validated = CreateWaitlistEntrySchema.parse(payload);

  if (isMockMode()) {
    const state = loadMockState();
    const entry: WaitlistEntry = {
      waitlistId: `wl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      ...validated,
      status: "WAITING",
      createdAt: new Date().toISOString(),
    };
    saveMockState({
      ...state,
      waitlist: [entry, ...state.waitlist],
    });
    return entry;
  }

  const data = await requestJson("/waitlist", WaitlistEntryResponseSchema, {
    method: "POST",
    body: JSON.stringify(validated),
  });
  notifyLiveGridUpdate();
  return data.entry;
}

export async function resetDemoDay(): Promise<GridStateSnapshot> {
  if (isMockMode()) {
    const fresh = buildDefaultState();
    saveMockState(fresh);
    return {
      wings: fresh.wings.map((w) => ({ ...w })),
      bookings: fresh.bookings.map((b) => ({ ...b })),
      waitlist: fresh.waitlist.map((w) => ({ ...w })),
    };
  }

  await requestJson("/reset", ResetResponseSchema, { method: "POST" });
  notifyLiveGridUpdate();
  return getGridSnapshot();
}

export async function getGridSnapshot(
  wingId?: string
): Promise<GridStateSnapshot> {
  const [wings, bookings, waitlist] = await Promise.all([
    getWings(),
    getBookings(wingId),
    getWaitlist(wingId),
  ]);
  return { wings, bookings, waitlist };
}
