import { z } from "zod";
import { SlotBookingSchema, SlotDateSchema } from "./booking";
import { WaitlistEntrySchema } from "./waitlist";
import { WingConfigSchema, WingSlotStatusSchema } from "./wing";

export const ApiErrorResponseSchema = z.object({
  error: z.string(),
  code: z.string().optional(),
  details: z.unknown().optional(),
});

export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;

export const SlotConflictDetailsSchema = z.object({
  wingId: z.string(),
  slotDate: z.string().optional(),
  timeSlot: z.string(),
  maxWatts: z.number().int().positive(),
  currentWatts: z.number().int().nonnegative().optional(),
  requestedWatts: z.number().int().positive(),
  nearestOpenSlot: WingSlotStatusSchema.nullable().optional(),
  suggestWaitlist: z.boolean().optional(),
});

export type SlotConflictDetails = z.infer<typeof SlotConflictDetailsSchema>;

export const BookSlotResponseSchema = z.object({
  booking: SlotBookingSchema,
  slot: WingSlotStatusSchema.extend({
    slotDate: z.string(),
  }),
  schedules: z.object({
    startScheduleName: z.string(),
    startExpression: z.string(),
    endScheduleName: z.string(),
    endExpression: z.string(),
  }),
});

export type BookSlotResponse = z.infer<typeof BookSlotResponseSchema>;

export const SkipSlotRequestSchema = z.object({
  bookingId: z.string().min(1, "bookingId is required"),
  slotDate: SlotDateSchema.optional(),
});

export type SkipSlotRequest = z.infer<typeof SkipSlotRequestSchema>;

export const SkipSlotResponseSchema = z.object({
  booking: SlotBookingSchema,
  slot: WingSlotStatusSchema.omit({ availableWatts: true }).extend({
    wingId: z.string(),
    slotDate: z.string(),
  }),
  poppedWaitlistEntry: WaitlistEntrySchema.nullable(),
  notificationMessageId: z.string().nullable(),
});

export type SkipSlotResponse = z.infer<typeof SkipSlotResponseSchema>;

export const ResetResponseSchema = z.object({
  status: z.literal("reset"),
  deletedCount: z.number().int().nonnegative(),
  wings: z.array(WingConfigSchema),
});

export type ResetResponse = z.infer<typeof ResetResponseSchema>;
