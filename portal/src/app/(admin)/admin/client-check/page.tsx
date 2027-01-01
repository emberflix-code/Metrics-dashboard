import { requireStaffPage, can } from '@/lib/staffAuth';
import ClientCheckView from './ClientCheckView';

export const dynamic = 'force-dynamic';

export default async function ClientCheckPage() {
  const staff = await requireStaffPage('client_check');
  const build = can(staff, 'build_dashboard');
  return <ClientCheckView canCreate={can(staff, 'clients.create')} canBuild={build && can(staff, 'clients.create')} canConnect={build && can(staff, 'clients.edit')} />;
}
