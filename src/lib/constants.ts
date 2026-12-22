import {
  DEFAULT_WINGS,
  SlotBookingSchema,
  WaitlistEntrySchema,
  WingConfigSchema,
  type ApplianceType,
  type SlotBooking,
  type WaitlistEntry,
  type WingConfig,
} from "@shared/index";

export interface MorningSlot {
  id: string;
  startLabel: string;
  rangeLabel: string;
}

export const MORNING_SLOTS: readonly MorningSlot[] = [
  { id: "06:30-06:45", startLabel: "06:30 AM", rangeLabel: "06:30 – 06:45 AM" },
  { id: "06:45-07:00", startLabel: "06:45 AM", rangeLabel: "06:45 – 07:00 AM" },
  { id: "07:00-07:15", startLabel: "07:00 AM", rangeLabel: "07:00 – 07:15 AM" },
  { id: "07:15-07:30", startLabel: "07:15 AM", rangeLabel: "07:15 – 07:30 AM" },
  { id: "07:30-07:45", startLabel: "07:30 AM", rangeLabel: "07:30 – 07:45 AM" },
  { id: "07:45-08:00", startLabel: "07:45 AM", rangeLabel: "07:45 – 08:00 AM" },
  { id: "08:00-08:15", startLabel: "08:00 AM", rangeLabel: "08:00 – 08:15 AM" },
  { id: "08:15-08:30", startLabel: "08:15 AM", rangeLabel: "08:15 – 08:30 AM" },
  { id: "08:30-08:45", startLabel: "08:30 AM", rangeLabel: "08:30 – 08:45 AM" },
  { id: "08:45-09:00", startLabel: "08:45 AM", rangeLabel: "08:45 – 09:00 AM" },
];

export interface StudentApplianceOption {
  type: Extract<ApplianceType, "GEYSER" | "IMMERSION_ROD">;
  label: string;
  watts: number;
  description: string;
}

export const STUDENT_APPLIANCES: readonly StudentApplianceOption[] = [
  {
    type: "GEYSER",
    label: "Geyser",
    watts: 2000,
    description: "Wall-mounted water heater",
  },
  {
    type: "IMMERSION_ROD",
    label: "Immersion Rod",
    watts: 1500,
    description: "Portable bucket heater",
  },
];

export const APPLIANCE_LABELS: Record<ApplianceType, string> = {
  GEYSER: "Geyser",
  IMMERSION_ROD: "Immersion Rod",
  KETTLE: "Kettle",
  IRON: "Iron",
  HAIR_DRYER: "Hair Dryer",
  INDUCTION: "Induction",
  OTHER: "Other",
};

const WING_LABELS: Record<string, string> = {
  "wing-a": "Hostel Wing A",
  "wing-b": "Hostel Wing B",
};

export function getWingLabel(wingId: string): string {
  return WING_LABELS[wingId] ?? wingId.toUpperCase();
}

export function getSlotLabel(slotId: string): string {
  return MORNING_SLOTS.find((s) => s.id === slotId)?.rangeLabel ?? slotId;
}

export function formatKw(watts: number): string {
  return `${(watts / 1000).toFixed(1)} kW`;
}

export type LoadTone = "green" | "yellow" | "red";

export function getLoadTone(committedWatts: number, maxWatts: number): LoadTone {
  if (maxWatts <= 0) return "red";
  const pct = (committedWatts / maxWatts) * 100;
  if (pct >= 90) return "red";
  if (pct >= 70) return "yellow";
  return "green";
}

export function calculateSlotWatts(
  bookings: readonly SlotBooking[],
  wingId: string,
  timeSlot: string
): number {
  return bookings
    .filter(
      (b) =>
        b.wingId === wingId &&
        b.timeSlot === timeSlot &&
        (b.status === "BOOKED" || b.status === "ACTIVE")
    )
    .reduce((sum, b) => sum + b.watts, 0);
}

/**
 * Searches forward from the selected slot first, then wraps to earlier morning
 * slots, returning the first window with enough remaining capacity.
 */
export function findNextOpenSlot(
  bookings: readonly SlotBooking[],
  wingId: string,
  maxWatts: number,
  requiredWatts: number,
  fromSlotId: string
): { slot: MorningSlot; committedWatts: number; freeWatts: number } | null {
  const startIndex = MORNING_SLOTS.findIndex((s) => s.id === fromSlotId);
  const ordered =
    startIndex >= 0
      ? [
          ...MORNING_SLOTS.slice(startIndex + 1),
          ...MORNING_SLOTS.slice(0, startIndex),
        ]
      : [...MORNING_SLOTS];

  for (const slot of ordered) {
    const committedWatts = calculateSlotWatts(bookings, wingId, slot.id);
    const freeWatts = maxWatts - committedWatts;
    if (freeWatts >= requiredWatts) {
      return { slot, committedWatts, freeWatts };
    }
  }
  return null;
}

export function createSeedWings(): WingConfig[] {
  return DEFAULT_WINGS.map((w) => WingConfigSchema.parse(w));
}

export function createSeedBookings(): SlotBooking[] {
  return [
    SlotBookingSchema.parse({
      bookingId: "bkg-100",
      studentName: "Kabir Verma",
      wingId: "wing-a",
      timeSlot: "06:45-07:00",
      applianceType: "GEYSER",
      watts: 2000,
      status: "COMPLETED",
    }),
    SlotBookingSchema.parse({
      bookingId: "bkg-101",
      studentName: "Aarav Sharma",
      wingId: "wing-a",
      timeSlot: "07:00-07:15",
      applianceType: "GEYSER",
      watts: 2000,
      status: "ACTIVE",
    }),
    SlotBookingSchema.parse({
      bookingId: "bkg-102",
      studentName: "Diya Nair",
      wingId: "wing-a",
      timeSlot: "07:00-07:15",
      applianceType: "GEYSER",
      watts: 2000,
      status: "BOOKED",
    }),
    SlotBookingSchema.parse({
      bookingId: "bkg-103",
      studentName: "Rohan Mehta",
      wingId: "wing-a",
      timeSlot: "07:15-07:30",
      applianceType: "IMMERSION_ROD",
      watts: 1500,
      status: "BOOKED",
    }),
    SlotBookingSchema.parse({
      bookingId: "bkg-104",
      studentName: "Neha Kulkarni",
      wingId: "wing-a",
      timeSlot: "07:30-07:45",
      applianceType: "GEYSER",
      watts: 2000,
      status: "BOOKED",
    }),
    SlotBookingSchema.parse({
      bookingId: "bkg-105",
      studentName: "Siddharth Rao",
      wingId: "wing-a",
      timeSlot: "07:30-07:45",
      applianceType: "GEYSER",
      watts: 2000,
      status: "BOOKED",
    }),
    SlotBookingSchema.parse({
      bookingId: "bkg-106",
      studentName: "Priya Menon",
      wingId: "wing-a",
      timeSlot: "07:30-07:45",
      applianceType: "GEYSER",
      watts: 2000,
      status: "BOOKED",
    }),
    SlotBookingSchema.parse({
      bookingId: "bkg-107",
      studentName: "Vikram Joshi",
      wingId: "wing-a",
      timeSlot: "08:00-08:15",
      applianceType: "GEYSER",
      watts: 2000,
      status: "BOOKED",
    }),
    SlotBookingSchema.parse({
      bookingId: "bkg-108",
      studentName: "Ananya Iyer",
      wingId: "wing-a",
      timeSlot: "08:00-08:15",
      applianceType: "IMMERSION_ROD",
      watts: 1500,
      status: "BOOKED",
    }),
    SlotBookingSchema.parse({
      bookingId: "bkg-109",
      studentName: "Ishaan Patel",
      wingId: "wing-b",
      timeSlot: "07:00-07:15",
      applianceType: "GEYSER",
      watts: 2000,
      status: "ACTIVE",
    }),
    SlotBookingSchema.parse({
      bookingId: "bkg-110",
      studentName: "Meera Nair",
      wingId: "wing-b",
      timeSlot: "07:00-07:15",
      applianceType: "IMMERSION_ROD",
      watts: 1500,
      status: "BOOKED",
    }),
  ];
}

export function createSeedWaitlist(): WaitlistEntry[] {
  return [
    WaitlistEntrySchema.parse({
      waitlistId: "wl-201",
      studentName: "Karan Malhotra",
      wingId: "wing-a",
      timeSlot: "07:30-07:45",
      applianceType: "GEYSER",
      watts: 2000,
      status: "WAITING",
      createdAt: "2026-12-22T06:55:00.000Z",
    }),
  ];
}
