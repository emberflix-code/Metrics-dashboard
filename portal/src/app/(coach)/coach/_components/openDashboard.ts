// View the client's dashboard as the client (audited impersonation); false when it failed.
export async function openClientDashboard(clientId: string): Promise<boolean> {
  try {
    const r = await fetch('/api/coach/impersonate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId }) });
    const j = await r.json();
    if (!r.ok) { alert(j.error || 'Could not open this dashboard'); return false; }
    window.location.href = j.redirect || '/dashboard';
    return true;
  } catch { return false; }
}
