import { notFound } from 'next/navigation';
import { requireCoachSession } from '@/lib/coachAuth';
import { can } from '@/lib/staffAuth';
import FulfillmentView from './FulfillmentView';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'GMN Fulfillment dashboard' };

// Ad results for every client by day, week or month. The numbers load after the page renders.
export default async function GmnFulfillmentPage() {
  const ctx = await requireCoachSession();
  if (!can(ctx.staff, 'gmn_fulfillment')) notFound();
  return <FulfillmentView />;
}
