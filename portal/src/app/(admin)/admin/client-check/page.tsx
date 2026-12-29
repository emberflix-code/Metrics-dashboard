import { notFound } from 'next/navigation';
import { requireStaffPage, can } from '@/lib/staffAuth';
import { canSee } from '@/lib/features';
import ClientCheckView from './ClientCheckView';

export const dynamic = 'force-dynamic';

export default async function ClientCheckPage() {
  const staff = await requireStaffPage('clients.view');
  if (!await canSee('client_check', { email: staff.email, isAdmin: true })) notFound();
  const build = await canSee('build_dashboard', { email: staff.email, isAdmin: true });
  return <ClientCheckView canCreate={can(staff, 'clients.create')} canBuild={build && can(staff, 'clients.create')} canConnect={build && can(staff, 'clients.edit')} />;
}
