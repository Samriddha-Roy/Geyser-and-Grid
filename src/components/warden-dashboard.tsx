"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  RotateCcw,
  Save,
  ShieldAlert,
  SlidersHorizontal,
  Users,
  Zap,
} from "lucide-react";
import type { SlotBooking, WaitlistEntry, WingConfig } from "@shared/index";
import { cn } from "cn";
import {
  FeedbackBanner,
  type FeedbackMessage,
} from "@/components/feedback-banner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  type GridStateSnapshot,
  getGridSnapshot,
  resetDemoDay,
  skipBooking,
  subscribeToGridUpdates,
  updateBookingStatus,
  updateWingConfig,
} from "@/lib/api";
import {
  APPLIANCE_LABELS,
  MORNING_SLOTS,
  calculateSlotWatts,
  formatKw,
  getLoadTone,
  getWingLabel,
} from "@/lib/constants";

const CAP_PRESETS_WATTS = [4500, 6000, 7500, 9000] as const;

export function WardenDashboard() {
  const [wings, setWings] = useState<WingConfig[]>([]);
  const [bookings, setBookings] = useState<SlotBooking[]>([]);
  const [waitlist, setWaitlist] = useState<WaitlistEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [selectedWingId, setSelectedWingId] = useState<string>("wing-a");
  const [capInputWatts, setCapInputWatts] = useState<string>("6000");
  const [feedback, setFeedback] = useState<FeedbackMessage | null>(null);

  const applySnapshot = useCallback((snapshot: GridStateSnapshot) => {
    setWings(snapshot.wings);
    setBookings(snapshot.bookings);
    setWaitlist(snapshot.waitlist);

    setSelectedWingId((current) => {
      const target =
        snapshot.wings.find((w) => w.wingId === current) ?? snapshot.wings[0];
      if (target) {
        setCapInputWatts(String(target.maxWatts));
        return target.wingId;
      }
      return current;
    });
  }, []);

  const loadSnapshot = useCallback(async () => {
    try {
      const snapshot = await getGridSnapshot();
      applySnapshot(snapshot);
    } catch (error) {
      setFeedback({
        type: "error",
        message:
          error instanceof Error ? error.message : "Failed to load grid state.",
      });
    } finally {
      setLoading(false);
    }
  }, [applySnapshot]);

  useEffect(() => {
    let active = true;

    async function init() {
      try {
        const snapshot = await getGridSnapshot();
        if (!active) return;
        applySnapshot(snapshot);
      } catch (error) {
        if (!active) return;
        setFeedback({
          type: "error",
          message:
            error instanceof Error
              ? error.message
              : "Failed to load grid state.",
        });
      } finally {
        if (active) setLoading(false);
      }
    }

    void init();
    const unsubscribe = subscribeToGridUpdates(() => {
      if (active) void loadSnapshot();
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [applySnapshot, loadSnapshot]);

  const activeWing = useMemo(
    () => wings.find((w) => w.wingId === selectedWingId) ?? wings[0],
    [wings, selectedWingId]
  );

  const maxWatts = activeWing?.maxWatts ?? 6000;

  const slotSummaries = useMemo(() => {
    return MORNING_SLOTS.map((slot) => {
      const activeBookings = bookings.filter(
        (b) =>
          b.wingId === selectedWingId &&
          b.timeSlot === slot.id &&
          (b.status === "BOOKED" || b.status === "ACTIVE")
      );
      const committedWatts = calculateSlotWatts(
        bookings,
        selectedWingId,
        slot.id
      );
      const slotWaitlist = waitlist.filter(
        (w) =>
          w.wingId === selectedWingId &&
          w.timeSlot === slot.id &&
          w.status === "WAITING"
      );
      const percent = Math.min(
        100,
        Math.round((committedWatts / Math.max(1, maxWatts)) * 100)
      );
      const tone = getLoadTone(committedWatts, maxWatts);

      return {
        slot,
        activeBookings,
        committedWatts,
        slotWaitlist,
        percent,
        tone,
        overCap: committedWatts > maxWatts,
      };
    });
  }, [bookings, waitlist, selectedWingId, maxWatts]);

  const metrics = useMemo(() => {
    const peakWatts = slotSummaries.reduce(
      (max, item) => Math.max(max, item.committedWatts),
      0
    );
    const totalActiveBookings = slotSummaries.reduce(
      (sum, item) => sum + item.activeBookings.length,
      0
    );
    const totalWaiting = slotSummaries.reduce(
      (sum, item) => sum + item.slotWaitlist.length,
      0
    );
    const overloadedSlots = slotSummaries.filter((s) => s.overCap).length;
    return { peakWatts, totalActiveBookings, totalWaiting, overloadedSlots };
  }, [slotSummaries]);

  function handleWingChange(nextWingId: string | null) {
    if (!nextWingId) return;
    setSelectedWingId(nextWingId);
    const found = wings.find((w) => w.wingId === nextWingId);
    if (found) {
      setCapInputWatts(String(found.maxWatts));
    }
    setFeedback(null);
  }

  async function handleSaveCap(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextWatts = Number(capInputWatts);
    if (!Number.isInteger(nextWatts) || nextWatts < 1000 || nextWatts > 25000) {
      setFeedback({
        type: "error",
        message: "Enter a whole-number cap between 1,000 W and 25,000 W.",
      });
      return;
    }

    setBusy(true);
    setFeedback(null);
    try {
      const updated = await updateWingConfig(selectedWingId, {
        maxWatts: nextWatts,
        slotDurationMinutes: activeWing?.slotDurationMinutes ?? 15,
      });
      await loadSnapshot();
      setFeedback({
        type: "success",
        message: `Updated ${getWingLabel(updated.wingId)} cap to ${updated.maxWatts} W (${formatKw(updated.maxWatts)}).`,
      });
    } catch (error) {
      setFeedback({
        type: "error",
        message:
          error instanceof Error ? error.message : "Failed to update load cap.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleResetSchedule() {
    setBusy(true);
    setFeedback(null);
    try {
      const fresh = await resetDemoDay();
      setWings(fresh.wings);
      setBookings(fresh.bookings);
      setWaitlist(fresh.waitlist);
      const wing =
        fresh.wings.find((w) => w.wingId === selectedWingId) ?? fresh.wings[0];
      if (wing) {
        setCapInputWatts(String(wing.maxWatts));
      }
      setFeedback({
        type: "success",
        message: "Schedule cleared and default wing load caps restored.",
      });
    } catch (error) {
      setFeedback({
        type: "error",
        message:
          error instanceof Error ? error.message : "Failed to reset schedule.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleBookingOverride(
    bookingId: string,
    status: "COMPLETED" | "SKIPPED"
  ) {
    setBusy(true);
    setFeedback(null);
    try {
      if (status === "SKIPPED") {
        const result = await skipBooking(bookingId);
        await loadSnapshot();
        const alertNote = result.notificationMessageId ? " · alert sent" : "";
        setFeedback({
          type: "success",
          message: `Skipped ${result.booking.studentName}'s booking (${formatKw(result.booking.watts)} freed${alertNote}).`,
        });
      } else {
        const updated = await updateBookingStatus(bookingId, status);
        await loadSnapshot();
        setFeedback({
          type: "success",
          message: `Marked ${updated.studentName}'s booking as ${updated.status}.`,
        });
      }
    } catch (error) {
      setFeedback({
        type: "error",
        message:
          error instanceof Error ? error.message : "Failed to update booking.",
      });
    } finally {
      setBusy(false);
    }
  }

  const parsedPreviewWatts = Number(capInputWatts);
  const previewKw =
    Number.isFinite(parsedPreviewWatts) && parsedPreviewWatts > 0
      ? formatKw(parsedPreviewWatts)
      : "—";

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-4 py-5 pb-12 sm:px-6 sm:py-7">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">
            Warden Load &amp; Slot Console
          </h1>
          <p className="text-sm text-muted-foreground">
            Set wing load caps, monitor morning demand, and manage active
            bookings.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Select value={selectedWingId} onValueChange={handleWingChange}>
            <SelectTrigger className="h-10 min-w-48 sm:w-52">
              <SelectValue placeholder="Choose wing" />
            </SelectTrigger>
            <SelectContent>
              {wings.map((wing) => (
                <SelectItem key={wing.wingId} value={wing.wingId}>
                  {getWingLabel(wing.wingId)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Button
            type="button"
            variant="destructive"
            size="default"
            disabled={busy}
            onClick={handleResetSchedule}
            className="h-10"
          >
            <RotateCcw className="size-4" />
            Reset Schedule
          </Button>
        </div>
      </div>

      <FeedbackBanner feedback={feedback} />

      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Card size="sm">
          <CardHeader className="pb-1">
            <CardDescription className="text-xs">Wing Load Cap</CardDescription>
            <CardTitle className="text-xl font-bold tabular-nums">
              {formatKw(maxWatts)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground tabular-nums">
            {maxWatts.toLocaleString()} W limit
          </CardContent>
        </Card>

        <Card size="sm">
          <CardHeader className="pb-1">
            <CardDescription className="text-xs">
              Peak Slot Load
            </CardDescription>
            <CardTitle className="text-xl font-bold tabular-nums">
              {formatKw(metrics.peakWatts)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground tabular-nums">
            {Math.round((metrics.peakWatts / Math.max(1, maxWatts)) * 100)}% of
            cap
          </CardContent>
        </Card>

        <Card size="sm">
          <CardHeader className="pb-1">
            <CardDescription className="text-xs">
              Active Bookings
            </CardDescription>
            <CardTitle className="text-xl font-bold tabular-nums">
              {metrics.totalActiveBookings}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Across 10 morning slots
          </CardContent>
        </Card>

        <Card size="sm">
          <CardHeader className="pb-1">
            <CardDescription className="text-xs">
              Waitlist Queue
            </CardDescription>
            <CardTitle className="text-xl font-bold tabular-nums">
              {metrics.totalWaiting}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Pending requests
          </CardContent>
        </Card>
      </section>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <SlidersHorizontal className="size-4 text-sky-500" />
            Circuit Load Cap — {getWingLabel(selectedWingId)}
          </CardTitle>
          <CardDescription>
            Maximum combined wattage allowed per 15-minute slot.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            onSubmit={handleSaveCap}
            className="flex flex-col gap-4 sm:flex-row sm:items-end"
          >
            <div className="flex-1 space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="max-watts-input">Max Active Watts (W)</Label>
                <span className="text-xs font-medium text-muted-foreground tabular-nums">
                  = {previewKw}
                </span>
              </div>
              <Input
                id="max-watts-input"
                type="number"
                min={1000}
                max={25000}
                step={500}
                value={capInputWatts}
                onChange={(e) => setCapInputWatts(e.target.value)}
                className="h-10 tabular-nums"
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {CAP_PRESETS_WATTS.map((preset) => (
                <Button
                  key={preset}
                  type="button"
                  size="sm"
                  variant={
                    Number(capInputWatts) === preset ? "default" : "outline"
                  }
                  onClick={() => setCapInputWatts(String(preset))}
                  className="h-10 tabular-nums"
                >
                  {formatKw(preset)}
                </Button>
              ))}
            </div>

            <Button
              type="submit"
              disabled={busy}
              className="h-10 shrink-0 px-4"
            >
              <Save className="size-4" />
              Update Cap
            </Button>
          </form>

          {metrics.overloadedSlots > 0 && (
            <div className="mt-3 flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-700 dark:text-rose-300">
              <ShieldAlert className="size-4 shrink-0" />
              <span>
                {metrics.overloadedSlots} morning slot(s) currently exceed{" "}
                {formatKw(maxWatts)}. Skip or complete bookings below.
              </span>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Zap className="size-4 text-amber-500" />
                Morning Slot Load (06:30 – 09:00 AM)
              </CardTitle>
              <CardDescription>
                Active bookings and waitlisted requests by time window.
              </CardDescription>
            </div>
            <Badge variant="outline" className="gap-1 text-xs">
              <Users className="size-3.5" />
              {getWingLabel(selectedWingId)} — Load Cap: {formatKw(maxWatts)}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {loading ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              Loading wing occupancy...
            </p>
          ) : (
            slotSummaries.map(
              ({
                slot,
                activeBookings,
                committedWatts,
                slotWaitlist,
                percent,
                tone,
                overCap,
              }) => (
                <div
                  key={slot.id}
                  className={cn(
                    "space-y-2.5 rounded-xl border p-3.5",
                    overCap
                      ? "border-rose-500/50 bg-rose-500/5"
                      : "border-border bg-card"
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold tabular-nums">
                        {slot.rangeLabel}
                      </span>
                      {overCap && (
                        <Badge
                          variant="destructive"
                          className="gap-1 text-[10px]"
                        >
                          <AlertTriangle className="size-3" />
                          Over Cap
                        </Badge>
                      )}
                      {slotWaitlist.length > 0 && (
                        <Badge variant="secondary" className="text-[10px]">
                          {slotWaitlist.length} waitlisted
                        </Badge>
                      )}
                    </div>

                    <div className="flex items-center gap-2 text-xs font-semibold tabular-nums">
                      <span>
                        {formatKw(committedWatts)} / {formatKw(maxWatts)}
                      </span>
                      <span className="text-muted-foreground">
                        ({percent}%)
                      </span>
                    </div>
                  </div>

                  <Progress value={percent} tone={tone} className="h-2.5" />

                  {activeBookings.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No active bookings — {formatKw(maxWatts)} available.
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-2 pt-0.5">
                      {activeBookings.map((booking) => (
                        <div
                          key={booking.bookingId}
                          className="flex items-center gap-2 rounded-lg border bg-muted/40 px-2.5 py-1.5 text-xs"
                        >
                          <span className="font-medium">
                            {booking.studentName}
                          </span>
                          <span className="text-muted-foreground">
                            {APPLIANCE_LABELS[booking.applianceType]} ·{" "}
                            {formatKw(booking.watts)}
                          </span>
                          <Badge variant="outline" className="text-[10px]">
                            {booking.status}
                          </Badge>
                          <div className="flex items-center gap-1">
                            <Button
                              type="button"
                              size="xs"
                              variant="secondary"
                              disabled={busy}
                              onClick={() =>
                                handleBookingOverride(
                                  booking.bookingId,
                                  "COMPLETED"
                                )
                              }
                            >
                              Done
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              disabled={busy}
                              onClick={() =>
                                handleBookingOverride(
                                  booking.bookingId,
                                  "SKIPPED"
                                )
                              }
                            >
                              Skip
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )
            )
          )}
        </CardContent>
      </Card>
    </div>
  );
}
