import { NextRequest, NextResponse } from 'next/server';
import { techLogsStaff } from '@/lib/techLogs/access';
import { importAuditCsv, ImportError } from '@/lib/techLogs/csv';

export const dynamic = 'force-dynamic';
const MAX_BYTES = 25 * 1024 * 1024;

export async function POST(req: NextRequest) {
  const staff = await techLogsStaff('sync.run');
  if (staff instanceof NextResponse) return staff;
  if (Number(req.headers.get('content-length') || 0) > MAX_BYTES + 100_000) return NextResponse.json({ error: 'That file is over 25 MB. Export a shorter date range.' }, { status: 413 });
  try {
    const form = await req.formData().catch(() => null);
    const file = form?.get('file');
    if (!(file instanceof File)) return NextResponse.json({ error: 'Choose the CSV file first.' }, { status: 400 });
    if (file.size > MAX_BYTES) return NextResponse.json({ error: 'That file is over 25 MB. Export a shorter date range.' }, { status: 413 });
    return NextResponse.json(await importAuditCsv(await file.text(), String(form?.get('club') ?? '')));
  } catch (err) {
    if (err instanceof ImportError) return NextResponse.json({ error: err.message }, { status: 400 });
    console.error('[TECH-LOGS] import failed', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'The file didn’t import. It’s safe to try it again: entries already saved aren’t added twice.' }, { status: 500 });
  }
}
