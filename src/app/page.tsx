import { AppHeader } from "@/components/app-header";
import { StudentDashboard } from "@/components/student-dashboard";

export default function HomePage() {
  return (
    <div className="flex min-h-full flex-1 flex-col bg-muted/20">
      <AppHeader />
      <main className="flex-1">
        <StudentDashboard />
      </main>
    </div>
  );
}
