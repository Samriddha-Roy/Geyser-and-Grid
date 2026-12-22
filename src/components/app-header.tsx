"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Flame, ShieldCheck, UserCheck } from "lucide-react";
import { cn } from "cn";
import { Badge } from "@/components/ui/badge";
import { isMockMode } from "@/lib/api";

export function AppHeader() {
  const pathname = usePathname();
  const modeLabel = isMockMode() ? "Local Mode" : "Live API";

  return (
    <header className="sticky top-0 z-30 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div className="flex items-center justify-between gap-2">
          <Link href="/" className="flex items-center gap-2.5">
            <span className="flex size-9 items-center justify-center rounded-xl bg-orange-500/15 text-orange-600 dark:text-orange-400">
              <Flame className="size-5" />
            </span>
            <div>
              <p className="text-base font-semibold leading-none tracking-tight">
                Geyser &amp; Grid
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Wing Power Scheduler
              </p>
            </div>
          </Link>

          <Badge
            variant="outline"
            className="sm:hidden text-[11px] font-medium"
          >
            {modeLabel}
          </Badge>
        </div>

        <div className="flex items-center justify-between gap-2 sm:justify-end">
          <nav
            aria-label="Primary navigation"
            className="grid w-full grid-cols-2 gap-1 rounded-xl bg-muted p-1 sm:w-auto sm:inline-flex"
          >
            <Link
              href="/"
              className={cn(
                "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-3.5 text-sm font-medium transition-colors",
                pathname === "/"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <UserCheck className="size-4" />
              Student
            </Link>
            <Link
              href="/warden"
              className={cn(
                "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-3.5 text-sm font-medium transition-colors",
                pathname === "/warden"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <ShieldCheck className="size-4" />
              Warden
            </Link>
          </nav>

          <Badge
            variant="outline"
            className="hidden sm:inline-flex text-[11px] font-medium"
          >
            {modeLabel}
          </Badge>
        </div>
      </div>
    </header>
  );
}
