import { NextRequest } from 'next/server';

// Receives Content-Security-Policy-Report-Only violation reports (see
// next.config.mjs). Used to learn which sites frame the app before
// frame-ancestors is enforced. Public on purpose (browsers send reports with
// no session); it only logs, once per embedding origin per process, so it
// can't be used to flood the logs.
const seen = new Set<string>();
const MAX_SEEN = 500;

export async function POST(req: NextRequest) {
  try {
    const text = (await req.text()).slice(0, 8_000);
    const body = JSON.parse(text);
    const r = body?.['csp-report'] ?? body?.[0]?.body ?? body;
    const blocked = String(r?.['blocked-uri'] ?? r?.blockedURL ?? '').slice(0, 200);
    const directive = String(r?.['violated-directive'] ?? r?.effectiveDirective ?? '').slice(0, 60);
    const doc = String(r?.['document-uri'] ?? r?.documentURL ?? '');
    let docPath = '';
    try { docPath = new URL(doc).pathname.slice(0, 100); } catch { /* ignore */ }
    const key = `${directive}|${blocked}`;
    if (blocked && !seen.has(key) && seen.size < MAX_SEEN) {
      seen.add(key);
      console.warn('[CSP-FRAME]', JSON.stringify({ directive, blocked, path: docPath }));
    }
  } catch { /* malformed report — ignore */ }
  return new Response(null, { status: 204 });
}
