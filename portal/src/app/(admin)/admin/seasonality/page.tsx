import { notFound } from 'next/navigation';
import { requireStaffPage } from '@/lib/staffAuth';
import { canSee } from '@/lib/features';
import SeasonalityView from './SeasonalityView';

export const dynamic = 'force-dynamic';

export default async function SeasonalityPage() {
  const staff = await requireStaffPage('clients.view');
  if (!await canSee('seasonality', { email: staff.email, isAdmin: true })) notFound();
  return (
    <div className="p-4 sm:p-6">
      <div className="max-w-[1400px] mx-auto">
        <h1 className="text-xl font-bold text-white">Seasonality</h1>
        <p className="text-sm text-slate-400 mt-0.5 max-w-3xl">
          Each club&rsquo;s numbers per month, counted the same way as its dashboard and weekly scorecard, and the leads we expect from here. Staff only: clients never see it, and coaches don&rsquo;t see it yet.
        </p>
        <SeasonalityView />
      </div>
    </div>
  );
}
