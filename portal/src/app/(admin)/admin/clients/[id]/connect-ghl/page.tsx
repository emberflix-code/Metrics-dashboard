import { notFound } from 'next/navigation';
import { requireStaffPage } from '@/lib/staffAuth';
import { canSee } from '@/lib/features';
import { query } from '@/lib/db';
import { scopeStatus } from '@/lib/bookingCalendarScore';
import ConnectGhl from './ConnectGhl';

export const dynamic = 'force-dynamic';

export default async function ConnectGhlPage({ params, searchParams }: { params: { id: string }; searchParams: { new?: string } }) {
  const staff = await requireStaffPage('clients.edit');
  if (!await canSee('build_dashboard', { email: staff.email, isAdmin: true })) notFound();
  const [c] = await query<{ id: string; name: string; is_rollup: boolean; has_token: boolean; location: string; tag: string; leads_source: string }>(
    `SELECT id, name, is_rollup, COALESCE(ghl_token_enc, '') <> '' AS has_token, COALESCE(ghl_location_id, '') AS location, COALESCE(ghl_leads_tag, '') AS tag, leads_source FROM clients WHERE id::text = $1`, [params.id]);
  if (!c || c.is_rollup) notFound();
  const scope = scopeStatus({ name: c.name, is_rollup: false, ghl_location_id: c.location });
  const alloy = scope === 'alloy';
  const built = searchParams.new === '1';
  const [ops] = built && alloy ? await query<{ id: string }>(`SELECT id FROM clients WHERE name ILIKE 'Alloy Ops' LIMIT 1`) : [];
  return (
    <ConnectGhl clientId={c.id} clientName={c.name} hasToken={c.has_token} location={c.location} tag={c.tag || (alloy ? 'new ad lead - gmn' : 'new ad lead')}
      leadsSource={c.leads_source} built={built} noAccess={['us_af', 'workout_anytime', 'cyclebar', 'omega'].includes(scope)} alloyOpsId={ops?.id ?? null} />
  );
}
