import { z } from "zod";
import { ApplianceTypeSchema, TimeSlotSchema } from "./booking";

export const WaitlistStatusSchema = z.enum([
  "WAITING",
  "PROMOTED",
  "EXPIRED",
  "CANCELLED",
]);

export type WaitlistStatus = z.infer<typeof WaitlistStatusSchema>;

export const WaitlistEntrySchema = z.object({
  waitlistId: z.string().min(1, "Waitlist ID is required"),
  studentName: z.string().min(1, "Student name is required").max(100),
  wingId: z.string().min(1, "Wing ID is required"),
  timeSlot: z.string().min(1, "Time slot is required"),
  applianceType: ApplianceTypeSchema,
  watts: z.number().int().positive("Watts must be a positive integer"),
  status: WaitlistStatusSchema,
  createdAt: z.string().min(1, "Created timestamp is required"),
});

export type WaitlistEntry = z.infer<typeof WaitlistEntrySchema>;

export const CreateWaitlistEntrySchema = WaitlistEntrySchema.omit({
  waitlistId: true,
  status: true,
  createdAt: true,
}).extend({
  timeSlot: TimeSlotSchema,
});

export type CreateWaitlistEntry = z.infer<typeof CreateWaitlistEntrySchema>;

export const WaitlistListResponseSchema = z.object({
  waitlist: z.array(WaitlistEntrySchema),
});

export type WaitlistListResponse = z.infer<typeof WaitlistListResponseSchema>;

export const WaitlistEntryResponseSchema = z.object({
  entry: WaitlistEntrySchema,
});

export type WaitlistEntryResponse = z.infer<typeof WaitlistEntryResponseSchema>;
