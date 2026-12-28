import { NextResponse } from 'next/server';
import { clientEmailTarget } from '@/lib/coach/clientEmail';
import { allSuggestions } from '@/lib/coach/emailSuggestions';

// Separate from the saved addresses because it asks GHL live.
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const t = await clientEmailTarget(params.id);
  if (t instanceof NextResponse) return t;
  return NextResponse.json({ suggestions: await allSuggestions(params.id) }, { headers: { 'Cache-Control': 'no-store' } });
}
