import type { Metadata } from 'next';
import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { can, getStaff } from '@/lib/staffAuth';
import { viewerFor } from '@/lib/mcp/auth';
import { readAuthRequest, sealTicket } from '@/lib/mcp/oauth';
import AuthShell from '../../(auth)/AuthShell';
import LoginForm from '../../(auth)/LoginForm';
import SwitchLogin from './SwitchLogin';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Connect Claude', robots: { index: false } };

const PRIMARY = 'w-full bg-blue-600 hover:bg-blue-500 text-white font-semibold text-sm py-2.5 rounded-lg transition-colors';
const SECONDARY = 'w-full border border-slate-700 hover:bg-slate-900 text-slate-300 font-semibold text-sm py-2.5 rounded-lg transition-colors';

function Notice({ children }: { children: React.ReactNode }) {
  return <div role="alert" className="bg-amber-500/10 border border-amber-500/30 rounded-lg px-4 py-3 text-sm text-amber-200">{children}</div>;
}

// Where Claude sends someone who clicks Connect: sign in with the normal
// dashboard login, then Allow or Cancel (handled by /api/oauth/authorize).
export default async function ConnectPage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const read = readAuthRequest(searchParams);
  if ('back' in read) redirect(read.back);
  if ('refused' in read) {
    return <AuthShell subtitle="Connect Claude"><Notice>This link didn’t come from Claude, so nothing was connected. Open Claude and click Connect there.</Notice></AuthShell>;
  }
  const { app } = read.request;

  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return (
      <AuthShell subtitle={`Sign in to connect ${app.name}`}>
        <Suspense><LoginForm stay /></Suspense>
      </AuthShell>
    );
  }

  const staff = session.user.impersonatedBy ? null : (await getStaff())?.staff;
  const viewer = staff ? await viewerFor(staff.id) : null;
  if (!viewer) {
    return (
      <AuthShell subtitle={`Connect ${app.name}`}>
        <div className="space-y-4">
          <Notice>
            {session.user.impersonatedBy
              ? 'You’re viewing the dashboard as someone else. Go back to your own login first, then click Connect in Claude again.'
              : <>Claude is for GMN staff logins that can open the coach board or marketer pages. <span className="break-all">{session.user.email}</span> can’t.</>}
          </Notice>
          {!session.user.impersonatedBy && <SwitchLogin className={SECONDARY} />}
        </div>
      </AuthShell>
    );
  }

  const reads = [
    ...(can(viewer.staff, 'coach.view') ? ['Clients, ad spend, leads and cost per lead', 'Monthly budgets and pacing', ...(can(viewer.staff, 'scorecard') ? ['Club scorecards'] : [])] : []),
    ...(can(viewer.staff, 'marketer.view') ? ['The marketing change log'] : []),
  ];
  return (
    <AuthShell subtitle={`Connect ${app.name} to the dashboard`}>
      <form method="post" action="/api/oauth/authorize" className="space-y-5">
        <input type="hidden" name="ticket" value={sealTicket(viewer.staff.id, read.request)} />
        <div className="rounded-lg border border-slate-800 bg-slate-900/50 px-4 py-4 text-sm text-slate-300 space-y-3">
          <p>Signed in as <span className="font-medium text-white break-all">{viewer.staff.email}</span></p>
          <div>
            <p className="mb-1.5">{app.name} will be able to read:</p>
            <ul className="list-disc pl-5 space-y-1 text-slate-400">{reads.map(r => <li key={r}>{r}</li>)}</ul>
          </div>
          <p className="text-slate-400">
            {viewer.scope.isAdmin ? 'It sees what this login sees.' : 'It sees only your own clubs.'} It can’t change anything, and it doesn’t get lead names or contact details.
          </p>
        </div>
        {app.onThisComputer && <Notice>Click Allow only if you just started this from Claude Code on this computer.</Notice>}
        <div className="space-y-2">
          <button type="submit" name="choice" value="allow" className={PRIMARY}>Allow</button>
          <button type="submit" name="choice" value="cancel" className={SECONDARY}>Cancel</button>
        </div>
        <p className="text-center text-xs text-slate-500">
          You’ll go back to {new URL(read.request.redirectUri).hostname}. <SwitchLogin className="text-blue-300 hover:text-blue-200" />
        </p>
      </form>
    </AuthShell>
  );
}
