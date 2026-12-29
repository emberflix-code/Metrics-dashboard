import { notFound } from 'next/navigation';
import { requireStaffPage, can } from '@/lib/staffAuth';
import { canSee } from '@/lib/features';
import TechLogsView from './TechLogsView';

export const dynamic = 'force-dynamic';

export default async function TechLogsPage() {
  const staff = await requireStaffPage('monitoring.view');
  if (!await canSee('tech_logs', { email: staff.email, isAdmin: true })) notFound();
  return (
    <div className="p-4 sm:p-6">
      <div className="max-w-[1500px] mx-auto">
        <h1 className="text-xl font-bold text-white">Tech logs</h1>
        <p className="text-sm text-slate-400 mt-0.5 max-w-3xl">Every change we find in each club&rsquo;s GHL account, checked every 3 hours. Staff only. It only reads GHL and never changes anything there.</p>
        <TechLogsView canRun={can(staff, 'sync.run')} canOpenClient={can(staff, 'clients.view')} />
      </div>
    </div>
  );
}
