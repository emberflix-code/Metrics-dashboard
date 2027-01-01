import { notFound } from 'next/navigation';
import { requireCoachSession } from '@/lib/coachAuth';
import { can } from '@/lib/staffAuth';
import FulfillmentSheetView from './FulfillmentSheetView';

export const dynamic = 'force-dynamic';

// The daily call: clubs red → yellow → green with their bookings, then the
// launches through Sunday. The numbers load after the page renders.
export default async function FulfillmentSheetPage() {
  const ctx = await requireCoachSession();
  if (!can(ctx.staff, 'fulfillment_sheet')) notFound();
  return <FulfillmentSheetView />;
}
