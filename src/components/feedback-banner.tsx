"use client";

import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { cn } from "cn";

export interface FeedbackMessage {
  type: "success" | "warning" | "error";
  message: string;
}

const FEEDBACK_STYLES: Record<FeedbackMessage["type"], string> = {
  error:
    "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300",
  warning:
    "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300",
  success:
    "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
};

export function FeedbackBanner({
  feedback,
}: {
  feedback: FeedbackMessage | null;
}) {
  if (!feedback) return null;

  const Icon = feedback.type === "success" ? CheckCircle2 : AlertTriangle;

  return (
    <div
      role="status"
      className={cn(
        "flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-medium",
        FEEDBACK_STYLES[feedback.type]
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0" />
      <span>{feedback.message}</span>
    </div>
  );
}
