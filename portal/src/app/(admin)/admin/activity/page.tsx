import { requireStaffPage } from '@/lib/staffAuth';
import ActivityClient from './ActivityClient';

export const dynamic = 'force-dynamic';

export default async function ActivityPage() {
  const staff = await requireStaffPage('users.manage');
  return (
    <div className="p-6">
      <div className="max-w-7xl mx-auto">
        <h1 className="text-xl font-bold text-white">Activity</h1>
        <p className="text-sm text-slate-400 mt-0.5 max-w-3xl">
          Who is signed in right now, which page they are on, every page they open, and access and email changes staff save.
          Page views can be missing if someone&apos;s browser blocks tracking; saved changes always show.
          Updates every 5 seconds. Kept for 30 days. Only logins that can manage Users &amp; Access see this page.
          Locations come from the visitor&apos;s IP (internet provider records): usually right on the state, the city can be off.
        </p>
        <ActivityClient viewerEmail={staff.email} />
      </div>
    </div>
  );
}
