"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BellPlus,
  Clock,
  Flame,
  SkipForward,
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
  ApiConflictError,
  type GridStateSnapshot,
  createBooking,
  getGridSnapshot,
  joinWaitlist,
  skipBooking,
  subscribeToGridUpdates,
} from "@/lib/api";
import {
  APPLIANCE_LABELS,
  MORNING_SLOTS,
  STUDENT_APPLIANCES,
  calculateSlotWatts,
  findNextOpenSlot,
  formatKw,
  getLoadTone,
  getSlotLabel,
  getWingLabel,
  type LoadTone,
  type StudentApplianceOption,
} from "@/lib/constants";

const STUDENT_NAME_STORAGE_KEY = "geyser_grid_student_name";

const TONE_BADGE_CLASSES: Record<LoadTone, string> = {
  green:
    "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  yellow:
    "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  red: "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300",
};

const TONE_LABEL: Record<LoadTone, string> = {
  green: "Normal Load",
  yellow: "High Load",
  red: "Near / At Cap",
};

export function StudentDashboard() {
  const [wings, setWings] = useState<WingConfig[]>([]);
  const [bookings, setBookings] = useState<SlotBooking[]>([]);
  const [waitlist, setWaitlist] = useState<WaitlistEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const [selectedWingId, setSelectedWingId] = useState<string>("wing-a");
  const [selectedSlotId, setSelectedSlotId] = useState<string>("07:00-07:15");
  const [selectedAppliance, setSelectedAppliance] =
    useState<StudentApplianceOption["type"]>("GEYSER");
  const [studentName, setStudentName] = useState<string>("Ananya Rao");
  const [feedback, setFeedback] = useState<FeedbackMessage | null>(null);

  const applySnapshot = useCallback((snapshot: GridStateSnapshot) => {
    setWings(snapshot.wings);
    setBookings(snapshot.bookings);
    setWaitlist(snapshot.waitlist);
    setSelectedWingId((current) =>
      snapshot.wings.some((w) => w.wingId === current)
        ? current
        : (snapshot.wings[0]?.wingId ?? "wing-a")
    );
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
        const savedName = window.localStorage.getItem(STUDENT_NAME_STORAGE_KEY);
        if (savedName) {
          setStudentName(savedName);
        }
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

  const applianceOption = useMemo(
    () =>
      STUDENT_APPLIANCES.find((a) => a.type === selectedAppliance) ??
      STUDENT_APPLIANCES[0],
    [selectedAppliance]
  );

  const committedWatts = useMemo(
    () => calculateSlotWatts(bookings, selectedWingId, selectedSlotId),
    [bookings, selectedWingId, selectedSlotId]
  );

  const loadPercent = Math.min(
    100,
    Math.round((committedWatts / Math.max(1, maxWatts)) * 100)
  );
  const loadTone = getLoadTone(committedWatts, maxWatts);
  const freeWatts = Math.max(0, maxWatts - committedWatts);
  const projectedWatts = committedWatts + applianceOption.watts;
  const isSlotFullForAppliance = projectedWatts > maxWatts;

  const nextOpenSlot = useMemo(
    () =>
      isSlotFullForAppliance
        ? findNextOpenSlot(
            bookings,
            selectedWingId,
            maxWatts,
            applianceOption.watts,
            selectedSlotId
          )
        : null,
    [
      isSlotFullForAppliance,
      bookings,
      selectedWingId,
      maxWatts,
      applianceOption.watts,
      selectedSlotId,
    ]
  );

  const activeWingBookings = useMemo(() => {
    const normalizedStudent = studentName.trim().toLowerCase();
    return bookings
      .filter(
        (b) =>
          b.wingId === selectedWingId &&
          (b.status === "BOOKED" || b.status === "ACTIVE")
      )
      .sort((a, b) => {
        const aIsMine = a.studentName.toLowerCase() === normalizedStudent;
        const bIsMine = b.studentName.toLowerCase() === normalizedStudent;
        if (aIsMine !== bIsMine) return aIsMine ? -1 : 1;
        if (a.timeSlot === selectedSlotId && b.timeSlot !== selectedSlotId) {
          return -1;
        }
        if (b.timeSlot === selectedSlotId && a.timeSlot !== selectedSlotId) {
          return 1;
        }
        return a.timeSlot.localeCompare(b.timeSlot);
      });
  }, [bookings, selectedWingId, selectedSlotId, studentName]);

  const slotWaitlist = useMemo(
    () =>
      waitlist.filter(
        (w) =>
          w.wingId === selectedWingId &&
          w.timeSlot === selectedSlotId &&
          w.status === "WAITING"
      ),
    [waitlist, selectedWingId, selectedSlotId]
  );

  function handleStudentNameChange(value: string) {
    setStudentName(value);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(STUDENT_NAME_STORAGE_KEY, value);
      } catch {
        // Ignore storage write failures in restricted browser modes.
      }
    }
  }

  async function handleBookSlot() {
    const trimmedName = studentName.trim();
    if (!trimmedName) {
      setFeedback({
        type: "error",
        message: "Enter your name before booking a slot.",
      });
      return;
    }

    setSubmitting(true);
    setFeedback(null);
    try {
      const booking = await createBooking({
        studentName: trimmedName,
        wingId: selectedWingId,
        timeSlot: selectedSlotId,
        applianceType: applianceOption.type,
        watts: applianceOption.watts,
      });
      await loadSnapshot();
      setFeedback({
        type: "success",
        message: `Booked ${applianceOption.label} (${formatKw(booking.watts)}) for ${getSlotLabel(booking.timeSlot)}.`,
      });
    } catch (error) {
      if (error instanceof ApiConflictError) {
        await loadSnapshot();
        const nearest = error.conflictDetails?.nearestOpenSlot;
        setFeedback({
          type: "warning",
          message: nearest
            ? `Slot cap reached. Next open slot: ${getSlotLabel(nearest.timeSlot)} (${formatKw(nearest.availableWatts)} remaining).`
            : "That slot is full. Join the waitlist or pick another time window.",
        });
      } else {
        setFeedback({
          type: "error",
          message:
            error instanceof Error ? error.message : "Failed to book slot.",
        });
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleJoinWaitlist() {
    const trimmedName = studentName.trim();
    if (!trimmedName) {
      setFeedback({
        type: "error",
        message: "Enter your name before joining the waitlist.",
      });
      return;
    }

    setSubmitting(true);
    setFeedback(null);
    try {
      const entry = await joinWaitlist({
        studentName: trimmedName,
        wingId: selectedWingId,
        timeSlot: selectedSlotId,
        applianceType: applianceOption.type,
        watts: applianceOption.watts,
      });
      await loadSnapshot();
      setFeedback({
        type: "warning",
        message: `Added ${entry.studentName} to the ${getSlotLabel(entry.timeSlot)} waitlist (${applianceOption.label}).`,
      });
    } catch (error) {
      setFeedback({
        type: "error",
        message:
          error instanceof Error ? error.message : "Failed to join waitlist.",
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSkipBooking(booking: SlotBooking) {
    setSubmitting(true);
    setFeedback(null);
    try {
      const result = await skipBooking(booking.bookingId);
      await loadSnapshot();
      const notes: string[] = [];
      if (result.poppedWaitlistEntry) {
        notes.push(`Promoted ${result.poppedWaitlistEntry.studentName}`);
      }
      if (result.notificationMessageId) {
        notes.push("alert sent");
      }
      setFeedback({
        type: "success",
        message: `Skipped ${booking.studentName}'s ${getSlotLabel(booking.timeSlot)} slot (${formatKw(booking.watts)} freed).${notes.length > 0 ? ` ${notes.join(" · ")}.` : ""}`,
      });
    } catch (error) {
      setFeedback({
        type: "error",
        message:
          error instanceof Error ? error.message : "Failed to update booking.",
      });
    } finally {
      setSubmitting(false);
    }
  }

  const selectedSlotStartLabel =
    MORNING_SLOTS.find((s) => s.id === selectedSlotId)?.startLabel ??
    selectedSlotId;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-4 py-5 pb-12 sm:px-6 sm:py-7">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">
            Morning Heating Schedule
          </h1>
          <p className="text-sm text-muted-foreground">
            Reserve a 15-minute slot within your wing&apos;s circuit limit.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Label
            htmlFor="student-wing-select"
            className="text-xs font-medium text-muted-foreground"
          >
            Wing
          </Label>
          <Select
            value={selectedWingId}
            onValueChange={(value) => {
              if (value) {
                setSelectedWingId(value);
                setFeedback(null);
              }
            }}
          >
            <SelectTrigger
              id="student-wing-select"
              className="h-10 w-full min-w-52 sm:w-56"
            >
              <SelectValue placeholder="Choose wing" />
            </SelectTrigger>
            <SelectContent>
              {wings.map((wing) => (
                <SelectItem key={wing.wingId} value={wing.wingId}>
                  {getWingLabel(wing.wingId)} ({formatKw(wing.maxWatts)})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <Card className="border-border/80 shadow-xs">
        <CardHeader className="pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardDescription className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide">
              <Zap className="size-4 text-amber-500" />
              {getWingLabel(selectedWingId)} — Load Cap: {formatKw(maxWatts)} ·{" "}
              {getSlotLabel(selectedSlotId)}
            </CardDescription>
            <Badge
              variant="outline"
              className={cn("font-medium", TONE_BADGE_CLASSES[loadTone])}
            >
              {TONE_LABEL[loadTone]} ({loadPercent}%)
            </Badge>
          </div>
          <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2">
            <CardTitle className="text-2xl font-bold tabular-nums sm:text-3xl">
              {formatKw(committedWatts)}{" "}
              <span className="text-base font-normal text-muted-foreground sm:text-lg">
                / {formatKw(maxWatts)}
              </span>
            </CardTitle>
            <span className="text-xs font-medium text-muted-foreground tabular-nums sm:text-sm">
              {formatKw(freeWatts)} remaining
            </span>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <Progress value={loadPercent} tone={loadTone} className="h-3.5" />
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              Selected appliance:{" "}
              <strong className="text-foreground">
                {applianceOption.label} ({formatKw(applianceOption.watts)})
              </strong>
            </span>
            <span
              className={cn(
                "font-medium tabular-nums",
                isSlotFullForAppliance
                  ? "text-rose-600 dark:text-rose-400"
                  : "text-emerald-600 dark:text-emerald-400"
              )}
            >
              {isSlotFullForAppliance
                ? `Projected ${formatKw(projectedWatts)} exceeds ${formatKw(maxWatts)} cap`
                : `After booking: ${formatKw(projectedWatts)} / ${formatKw(maxWatts)}`}
            </span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Clock className="size-4 text-sky-500" />
                Morning Slots (06:30 – 09:00 AM)
              </CardTitle>
              <CardDescription>
                Select a 15-minute window to view load or book.
              </CardDescription>
            </div>
            <Badge variant="secondary" className="text-xs">
              15-min intervals
            </Badge>
          </div>
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              Loading morning schedule...
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
              {MORNING_SLOTS.map((slot) => {
                const slotWatts = calculateSlotWatts(
                  bookings,
                  selectedWingId,
                  slot.id
                );
                const slotPct = Math.min(
                  100,
                  Math.round((slotWatts / Math.max(1, maxWatts)) * 100)
                );
                const slotTone = getLoadTone(slotWatts, maxWatts);
                const cannotFitSelected =
                  slotWatts + applianceOption.watts > maxWatts;
                const isSelected = selectedSlotId === slot.id;

                return (
                  <button
                    key={slot.id}
                    type="button"
                    onClick={() => {
                      setSelectedSlotId(slot.id);
                      setFeedback(null);
                    }}
                    className={cn(
                      "flex flex-col items-start gap-2 rounded-xl border p-3 text-left transition-all active:scale-[0.99]",
                      isSelected
                        ? "border-primary bg-primary/5 ring-2 ring-primary/25"
                        : "border-border bg-card hover:bg-muted/50"
                    )}
                  >
                    <div className="flex w-full items-center justify-between gap-1">
                      <span className="text-sm font-semibold tabular-nums">
                        {slot.startLabel}
                      </span>
                      <span
                        className={cn(
                          "rounded-full px-1.5 py-0.5 text-[10px] font-semibold",
                          slotWatts >= maxWatts
                            ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                            : cannotFitSelected
                              ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                              : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                        )}
                      >
                        {slotWatts >= maxWatts
                          ? "Full"
                          : cannotFitSelected
                            ? "Tight"
                            : "Open"}
                      </span>
                    </div>

                    <div className="w-full space-y-1">
                      <div className="flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
                        <span>{formatKw(slotWatts)}</span>
                        <span>/ {formatKw(maxWatts)}</span>
                      </div>
                      <Progress
                        value={slotPct}
                        tone={slotTone}
                        className="h-1.5"
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-5 lg:grid-cols-12">
        <Card className="lg:col-span-6">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Flame className="size-4 text-orange-500" />
              Book a Slot
            </CardTitle>
            <CardDescription>
              Selected window:{" "}
              <span className="font-medium text-foreground">
                {getSlotLabel(selectedSlotId)}
              </span>
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="student-name-input">Student Name</Label>
              <Input
                id="student-name-input"
                placeholder="Enter your name"
                value={studentName}
                onChange={(e) => handleStudentNameChange(e.target.value)}
                className="h-10"
              />
            </div>

            <div className="space-y-2">
              <Label>Appliance</Label>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {STUDENT_APPLIANCES.map((item) => {
                  const active = selectedAppliance === item.type;
                  return (
                    <button
                      key={item.type}
                      type="button"
                      onClick={() => {
                        setSelectedAppliance(item.type);
                        setFeedback(null);
                      }}
                      className={cn(
                        "flex items-center justify-between gap-3 rounded-xl border p-3.5 text-left transition-all",
                        active
                          ? "border-primary bg-primary/5 ring-2 ring-primary/25"
                          : "border-border hover:bg-muted/50"
                      )}
                    >
                      <div>
                        <p className="text-sm font-semibold">{item.label}</p>
                        <p className="text-xs text-muted-foreground">
                          {item.description}
                        </p>
                      </div>
                      <Badge
                        variant={active ? "default" : "secondary"}
                        className="shrink-0 tabular-nums"
                      >
                        {formatKw(item.watts)}
                      </Badge>
                    </button>
                  );
                })}
              </div>
            </div>

            <FeedbackBanner feedback={feedback} />

            {isSlotFullForAppliance ? (
              <div className="space-y-3 rounded-xl border border-rose-500/30 bg-rose-500/5 p-3.5">
                <div className="flex items-start gap-2 text-xs text-rose-700 dark:text-rose-300">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                  <div>
                    <p className="font-semibold">
                      {committedWatts >= maxWatts
                        ? `${getSlotLabel(selectedSlotId)} is full (${formatKw(committedWatts)} / ${formatKw(maxWatts)})`
                        : `Insufficient capacity for ${applianceOption.label} (${formatKw(applianceOption.watts)})`}
                    </p>
                    <p className="mt-0.5 text-rose-600/90 dark:text-rose-300/90">
                      {formatKw(freeWatts)} remaining in this window.
                    </p>
                  </div>
                </div>

                <Button
                  type="button"
                  variant="destructive"
                  size="lg"
                  disabled={submitting}
                  onClick={handleJoinWaitlist}
                  className="h-11 w-full text-sm font-semibold"
                >
                  <BellPlus className="size-4" />
                  Join Waitlist ({applianceOption.label} ·{" "}
                  {formatKw(applianceOption.watts)})
                </Button>

                {nextOpenSlot ? (
                  <div className="flex flex-col gap-2 rounded-lg border bg-background p-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="text-xs">
                      <p className="font-semibold text-foreground">
                        Next Open Slot
                      </p>
                      <p className="mt-0.5 text-muted-foreground tabular-nums">
                        {nextOpenSlot.slot.rangeLabel} ·{" "}
                        {formatKw(nextOpenSlot.freeWatts)} remaining
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setSelectedSlotId(nextOpenSlot.slot.id);
                        setFeedback(null);
                      }}
                      className="shrink-0"
                    >
                      Switch to {nextOpenSlot.slot.startLabel}
                      <ArrowRight className="size-3.5" />
                    </Button>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    No open slots remain for {applianceOption.label}. Join the
                    waitlist to be promoted if a booking is skipped.
                  </p>
                )}
              </div>
            ) : (
              <Button
                type="button"
                size="lg"
                disabled={submitting}
                onClick={handleBookSlot}
                className="h-11 w-full text-sm font-semibold"
              >
                Book {selectedSlotStartLabel} ({applianceOption.label} ·{" "}
                {formatKw(applianceOption.watts)})
              </Button>
            )}
          </CardContent>
        </Card>

        <div className="flex flex-col gap-5 lg:col-span-6">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-base">
                    Active Bookings · {getWingLabel(selectedWingId)}
                  </CardTitle>
                  <CardDescription>
                    Release a slot early if you no longer need it.
                  </CardDescription>
                </div>
                <Badge variant="secondary" className="tabular-nums">
                  {activeWingBookings.length} active
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-2.5">
              {activeWingBookings.length === 0 ? (
                <p className="rounded-lg border border-dashed py-6 text-center text-sm text-muted-foreground">
                  No active bookings for {getWingLabel(selectedWingId)}.
                </p>
              ) : (
                activeWingBookings.map((booking) => {
                  const isMine =
                    booking.studentName.toLowerCase() ===
                    studentName.trim().toLowerCase();
                  const isCurrentSlot = booking.timeSlot === selectedSlotId;

                  return (
                    <div
                      key={booking.bookingId}
                      className={cn(
                        "flex flex-col gap-3 rounded-xl border p-3 sm:flex-row sm:items-center sm:justify-between",
                        isCurrentSlot
                          ? "border-primary/40 bg-primary/5"
                          : "bg-card"
                      )}
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-semibold">
                            {booking.studentName}
                          </span>
                          {isMine && (
                            <Badge variant="default" className="text-[10px]">
                              You
                            </Badge>
                          )}
                          <Badge variant="outline" className="text-[10px]">
                            {booking.status}
                          </Badge>
                        </div>
                        <p className="text-xs text-muted-foreground tabular-nums">
                          {getSlotLabel(booking.timeSlot)} ·{" "}
                          {APPLIANCE_LABELS[booking.applianceType]} (
                          {formatKw(booking.watts)})
                        </p>
                      </div>

                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={submitting}
                        onClick={() => handleSkipBooking(booking)}
                        className="h-9 shrink-0 border-amber-500/40 text-amber-700 hover:bg-amber-500/10 dark:text-amber-300"
                      >
                        <SkipForward className="size-3.5" />
                        Skip Slot
                      </Button>
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-base">
                  Slot Waitlist ({getSlotLabel(selectedSlotId)})
                </CardTitle>
                <Badge variant="outline" className="tabular-nums">
                  {slotWaitlist.length} waiting
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-2">
              {slotWaitlist.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No students waiting for {getSlotLabel(selectedSlotId)}.
                </p>
              ) : (
                slotWaitlist.map((entry, index) => (
                  <div
                    key={entry.waitlistId}
                    className="flex items-center justify-between rounded-lg border px-3 py-2 text-xs"
                  >
                    <div>
                      <p className="font-semibold">
                        #{index + 1} · {entry.studentName}
                      </p>
                      <p className="text-muted-foreground tabular-nums">
                        {APPLIANCE_LABELS[entry.applianceType]} ·{" "}
                        {formatKw(entry.watts)}
                      </p>
                    </div>
                    <Badge variant="secondary">{entry.status}</Badge>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
