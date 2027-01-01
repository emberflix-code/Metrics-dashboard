import { notFound } from 'next/navigation';
import { requireStaffPage, can } from '@/lib/staffAuth';
import BuildDashboardView from './BuildDashboardView';

export const dynamic = 'force-dynamic';

export default async function BuildDashboardPage({ searchParams }: { searchParams: { club?: string } }) {
  const staff = await requireStaffPage(['clients.create', 'clients.edit']);
  if (!can(staff, 'build_dashboard')) notFound();
  return <BuildDashboardView canCreate={can(staff, 'clients.create')} canEdit={can(staff, 'clients.edit')} initialClub={typeof searchParams.club === 'string' ? searchParams.club : ''} />;
}
