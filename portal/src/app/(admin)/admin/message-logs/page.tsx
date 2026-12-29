import { notFound } from 'next/navigation';
import { requireStaffPage, can } from '@/lib/staffAuth';
import { canSee } from '@/lib/features';
import MessageLogsView from './MessageLogsView';

export const dynamic = 'force-dynamic';

export default async function MessageLogsPage() {
  const staff = await requireStaffPage('messages.view');
  if (!await canSee('message_logs', { email: staff.email, isAdmin: true })) notFound();
  return (
    <div className="p-4 sm:p-6">
      <div className="max-w-[1500px] mx-auto">
        <h1 className="text-xl font-bold text-white">Messaging logs</h1>
        <p className="text-sm text-slate-400 mt-0.5 max-w-3xl">Texts, calls, emails and social messages between each club and its leads and members, copied from GHL every 30 minutes. Staff only. It only reads GHL and never sends anything.</p>
        <MessageLogsView canOpenClient={can(staff, 'clients.view')} />
      </div>
    </div>
  );
}
