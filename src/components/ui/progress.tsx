"use client";

import * as React from "react";
import { cn } from "cn";
import type { LoadTone } from "@/lib/constants";

interface ProgressProps extends React.ComponentProps<"div"> {
  value?: number;
  tone?: LoadTone;
  indicatorClassName?: string;
}

const TONE_INDICATOR_CLASSES: Record<LoadTone, string> = {
  green: "bg-emerald-500",
  yellow: "bg-amber-500",
  red: "bg-rose-500",
};

function Progress({
  className,
  value = 0,
  tone = "green",
  indicatorClassName,
  ...props
}: ProgressProps) {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));

  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped}
      data-slot="progress"
      className={cn(
        "relative h-3 w-full overflow-hidden rounded-full bg-muted",
        className
      )}
      {...props}
    >
      <div
        data-slot="progress-indicator"
        className={cn(
          "h-full rounded-full transition-all duration-300 ease-out",
          TONE_INDICATOR_CLASSES[tone],
          indicatorClassName
        )}
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}

export { Progress };
