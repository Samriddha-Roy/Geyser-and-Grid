import { z } from "zod";

const TIME_SLOT_REGEX = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidTimeSlot(value: string): boolean {
  const match = TIME_SLOT_REGEX.exec(value);
  if (!match) return false;
  const startMinutes = Number(match[1]) * 60 + Number(match[2]);
  const endMinutes = Number(match[3]) * 60 + Number(match[4]);
  return endMinutes > startMinutes;
}

export const TimeSlotSchema = z
  .string()
  .refine(isValidTimeSlot, {
    message: "timeSlot must be in HH:MM-HH:MM format with end > start",
  });

export const SlotDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "date must be in YYYY-MM-DD format");

export const BookingStatusSchema = z.enum([
  "BOOKED",
  "ACTIVE",
  "SKIPPED",
  "COMPLETED",
]);

export type BookingStatus = z.infer<typeof BookingStatusSchema>;

export const ApplianceTypeSchema = z.enum([
  "GEYSER",
  "IMMERSION_ROD",
  "KETTLE",
  "IRON",
  "HAIR_DRYER",
  "INDUCTION",
  "OTHER",
]);

export type ApplianceType = z.infer<typeof ApplianceTypeSchema>;

export const SlotBookingSchema = z.object({
  bookingId: z.string().min(1, "Booking ID is required"),
  studentName: z.string().min(1, "Student name is required").max(100),
  wingId: z.string().min(1, "Wing ID is required"),
  timeSlot: z.string().min(1, "Time slot is required"),
  applianceType: ApplianceTypeSchema,
  watts: z.number().int().positive("Watts must be a positive integer"),
  status: BookingStatusSchema,
});

export type SlotBooking = z.infer<typeof SlotBookingSchema>;

export const CreateSlotBookingSchema = SlotBookingSchema.omit({
  bookingId: true,
  status: true,
});

export type CreateSlotBooking = z.infer<typeof CreateSlotBookingSchema>;

export const BookSlotRequestSchema = CreateSlotBookingSchema.extend({
  timeSlot: TimeSlotSchema,
  slotDate: SlotDateSchema.optional(),
});

export type BookSlotRequest = z.infer<typeof BookSlotRequestSchema>;

export const UpdateSlotBookingStatusSchema = z.object({
  status: BookingStatusSchema,
});

export type UpdateSlotBookingStatus = z.infer<
  typeof UpdateSlotBookingStatusSchema
>;

export const BookingsListResponseSchema = z.object({
  bookings: z.array(SlotBookingSchema),
});

export type BookingsListResponse = z.infer<typeof BookingsListResponseSchema>;

export const BookingResponseSchema = z.object({
  booking: SlotBookingSchema,
});

export type BookingResponse = z.infer<typeof BookingResponseSchema>;
