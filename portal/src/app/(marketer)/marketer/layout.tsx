import { requireMarketerSession } from '@/lib/marketerAuth';
import StaffShell from '@/components/staff/StaffShell';

// Agency-wide views for the marketing specialists (and admins). The session
// gate lives here so every page under /marketer inherits it; middleware.ts
// additionally redirects client sessions away before they reach this layout.
export default async function MarketerLayout({ children }: { children: React.ReactNode }) {
  await requireMarketerSession();
  return <StaffShell><main className="mx-auto max-w-[1600px] px-4 py-6 sm:px-6">{children}</main></StaffShell>;
}
