import { requireStaffPage } from '@/lib/staffAuth';
import BookingCalendarsClient from './BookingCalendarsClient';

export const dynamic = 'force-dynamic';

export default async function BookingCalendarsPage() {
  await requireStaffPage('clients.edit');
  return (
    <div className="p-6">
      <div className="max-w-7xl mx-auto">
        <h1 className="text-xl font-bold text-white">Booking calendars</h1>
        <p className="text-sm text-slate-400 mt-0.5 max-w-3xl">
          Which GoHighLevel calendar(s) count as each club&apos;s bookings. Suggestions come from the last 90 days of appointments in the GHL cache:
          a calendar is suggested when at least 40% of the people booked on it are our ad leads (Leads Tag), at least 5 people booked, and it doesn&apos;t look internal
          (staff, shifts, long blocks, one contact). Nothing is saved until you confirm. Alloy locations come from the tracker sheet.
          US Anytime Fitness, Workout Anytime, CycleBar and Omega are skipped: we have no access to their CRM.
        </p>
        <BookingCalendarsClient />
      </div>
    </div>
  );
}
