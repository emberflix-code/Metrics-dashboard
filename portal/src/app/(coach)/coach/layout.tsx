import { requireCoachSession } from '@/lib/coachAuth';
import StaffShell from '@/components/staff/StaffShell';

// The session gate lives here so every page under /coach inherits it;
// middleware.ts additionally redirects client sessions away before they reach
// this layout.
export default async function CoachLayout({ children }: { children: React.ReactNode }) {
  await requireCoachSession();
  return <StaffShell><main className="mx-auto max-w-[1800px] px-4 py-6 sm:px-6">{children}</main></StaffShell>;
}
