import { notFound } from 'next/navigation';
import { requireCoachSession } from '@/lib/coachAuth';
import { canSeeFeature } from '@/lib/staffFeatures';
import FulfillmentSheetView from './FulfillmentSheetView';

export const dynamic = 'force-dynamic';

// The daily call: clubs red → yellow → green with their bookings, then the
// launches through Sunday. The numbers load after the page renders.
export default async function FulfillmentSheetPage() {
  const { session } = await requireCoachSession();
  if (!await canSeeFeature('fulfillment_sheet', session.user.email)) notFound();
  return <FulfillmentSheetView />;
}
