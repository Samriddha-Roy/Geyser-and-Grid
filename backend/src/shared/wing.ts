import { z } from "zod";

export const WingConfigSchema = z.object({
  wingId: z.string().min(1, "Wing ID is required"),
  maxWatts: z.number().int().positive("Max watts must be a positive integer"),
  slotDurationMinutes: z
    .number()
    .int()
    .min(5, "Slot duration must be at least 5 minutes")
    .max(240, "Slot duration cannot exceed 240 minutes"),
});

export type WingConfig = z.infer<typeof WingConfigSchema>;

export const WingSlotStatusSchema = z.object({
  timeSlot: z.string().min(1),
  activeWatts: z.number().int().nonnegative(),
  bookingCount: z.number().int().nonnegative(),
  availableWatts: z.number().int().nonnegative(),
});

export type WingSlotStatus = z.infer<typeof WingSlotStatusSchema>;

export const WingStatusResponseSchema = WingConfigSchema.extend({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  slots: z.array(WingSlotStatusSchema),
});

export type WingStatusResponse = z.infer<typeof WingStatusResponseSchema>;

export const WingsListResponseSchema = z.object({
  wings: z.array(WingConfigSchema),
});

export type WingsListResponse = z.infer<typeof WingsListResponseSchema>;

export const WingConfigResponseSchema = z.object({
  wing: WingConfigSchema,
});

export type WingConfigResponse = z.infer<typeof WingConfigResponseSchema>;

export const DEFAULT_WINGS: readonly WingConfig[] = [
  { wingId: "wing-a", maxWatts: 6000, slotDurationMinutes: 15 },
  { wingId: "wing-b", maxWatts: 4500, slotDurationMinutes: 15 },
];
