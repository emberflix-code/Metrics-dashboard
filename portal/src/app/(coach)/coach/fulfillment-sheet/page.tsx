import { notFound } from 'next/navigation';
import { requireCoachSession } from '@/lib/coachAuth';
import { coachFeaturesFor } from '@/lib/features';
import FulfillmentSheetView from './FulfillmentSheetView';

export const dynamic = 'force-dynamic';

// The daily call: clubs red → yellow → green with their bookings, then the
// launches through Sunday. The numbers load after the page renders.
export default async function FulfillmentSheetPage() {
  const ctx = await requireCoachSession();
  const { session } = ctx;
  if (!(await coachFeaturesFor(session, ctx.isAdmin)).fulfillment_sheet) notFound();
  return <FulfillmentSheetView />;
}
