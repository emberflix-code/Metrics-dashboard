import { requireStaffPage } from '@/lib/staffAuth';
import { boardYesterday } from '@/lib/coach/dateRange';
import LeadsCheckClient from './LeadsCheckClient';

export const dynamic = 'force-dynamic';

export default async function LeadsCheckPage() {
  await requireStaffPage('overview.view');
  return (
    <div className="p-6">
      <div className="max-w-7xl mx-auto">
        <h1 className="text-xl font-bold text-white">Leads check</h1>
        <p className="text-sm text-slate-400 mt-0.5 max-w-3xl">
          GoHighLevel leads vs the leads sheet for every location that has both, with the days they disagree on.
          Counted the same way as the dashboards&apos; Leads card: GHL leads are people (Leads Tag / Ad Form rule) dated in the club&apos;s time zone;
          sheet leads are the sheet&apos;s Leads column by its Day column, so repeat or test submissions count there.
          Pulled live from GHL and Google Sheets, so a full check takes about a minute.
        </p>
        <LeadsCheckClient yesterday={boardYesterday()} />
      </div>
    </div>
  );
}
