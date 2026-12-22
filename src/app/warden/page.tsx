import { AppHeader } from "@/components/app-header";
import { WardenDashboard } from "@/components/warden-dashboard";

export default function WardenPage() {
  return (
    <div className="flex min-h-full flex-1 flex-col bg-muted/20">
      <AppHeader />
      <main className="flex-1">
        <WardenDashboard />
      </main>
    </div>
  );
}
