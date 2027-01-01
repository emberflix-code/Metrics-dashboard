import { requireCoachSession } from '@/lib/coachAuth';
import { type CoachClient, loadCoachClients, listCoachNames, loadReactivationClubs } from '@/lib/coach/scope';
import { loadBoardPrefs } from '@/lib/coach/prefs';
import { isGoogleOnlyClient } from '@/lib/meta';
import { deliveryAddress, getEmailSettings } from '@/lib/mailer';
import { can, getStaff } from '@/lib/staffAuth';
import { sheetSuggestions } from '@/lib/coach/emailSuggestions';
import { clientsWithNoteOn } from '@/lib/scorecard/notes';
import { getSchedules } from '@/lib/scorecard/schedule';
import { FRIDAY, lastFullWeek } from '@/lib/scorecard/weeks';
import CoachBoard, { type BoardClient } from './_components/CoachBoard';

export const dynamic = 'force-dynamic';

function emailInfo(c: CoachClient, blockedDomains: string) {
  const dest = deliveryAddress(c.loginEmail, c.contactEmail, blockedDomains);
  return { main: 'to' in dest ? dest.to : '', cc: c.ccEmails, suggestions: sheetSuggestions(c.contacts.ownerEmail, c.contacts.gymEmail, blockedDomains) };
}

// Board shell only: the coach's clients and settings. No metric queries here —
// the numbers load after the page renders (/api/coach/board-metrics), only
// for the columns the coach has switched on.
export default async function CoachPage() {
  const ctx = await requireCoachSession();
  const prefs = await loadBoardPrefs(ctx.session.user.id, ctx.isAdmin);
  // Admins load everyone once and filter by coach in the browser.
  const [clients, coachNames, reactivations, email, me] = await Promise.all([
    loadCoachClients(ctx), ctx.isAdmin ? listCoachNames() : Promise.resolve([]), loadReactivationClubs(ctx),
    getEmailSettings().catch(() => null), getStaff(),
  ]);

  const canEmail = !ctx.isAdmin || can(me?.staff, 'clients.secrets');
  const features = { scorecard: can(ctx.staff, 'scorecard'), scorecard_notes: can(ctx.staff, 'scorecard_notes'), forecast: can(ctx.staff, 'forecast') };
  // Each club's scorecard week (its own setting, else its coach's default, else Friday → Thursday),
  // and the dot on the Scorecard icon: clubs with a coach note for their last finished week.
  const clubs = clients.filter(c => !c.isRollup);
  const schedules = features.scorecard ? await getSchedules(clubs.map(c => ({ id: c.id, coachName: c.coachName }))).catch(() => null) : null;
  const weekStartOf = (id: string) => schedules?.get(id)?.effective.weekStart ?? FRIDAY;
  const noted = new Set(features.scorecard_notes
    ? await clientsWithNoteOn(clubs.map(c => ({ clientId: c.id, since: lastFullWeek(weekStartOf(c.id)).since }))).catch(() => [] as string[])
    : []);

  const rows: BoardClient[] = clients.map(c => ({
    id: c.id,
    name: c.name,
    isRollup: c.isRollup,
    marketingType: c.marketingType,
    sortOrder: c.sortOrder,
    offer: c.offer,
    offerDetails: c.offerDetails,
    launchDate: c.launchDate,
    coachName: c.coachName,
    contactName: c.contactName,
    locationAddress: c.locationAddress,
    contacts: c.contacts,
    billing: c.billing,
    leadsSource: c.leadsSource,
    hasMeta: !isGoogleOnlyClient({ ad_account_ids: c.adAccountIds, google_data_source: c.googleDataSource }) && (c.adAccountIds.length > 0 || c.isRollup),
    hasGoogle: c.googleDataSource === 'api' ? c.googleCustomerIds.length > 0 : !!c.googleSheetTab,
    googleSource: c.googleDataSource === 'api' ? 'api' : c.googleSheetTab ? 'sheet' : null,
    hasGhl: c.hasGhlToken,
    dataSource: c.dataSource,
    showCreativesV3: c.showCreativesV3,
    showBookings: c.showBookings,
    cpaEnabled: c.cpaEnabled,
    ltvEnabled: c.ltvEnabled,
    hasLeadsSheet: c.hasLeadsSheet,
    email: canEmail && c.loginEmail ? emailInfo(c, email?.blockedDomains ?? 'gmn.com') : null,
    hasScorecardNote: noted.has(c.id),
    scorecardWeekStart: weekStartOf(c.id),
  }));

  if (!ctx.isAdmin && !ctx.coachName) {
    return (
      <div className="max-w-xl mx-auto mt-16 text-center text-slate-400 text-sm">
        Your coach login isn&apos;t linked to a coach name yet, so there are no clients to show. Ask an admin to set your name in Admin → Settings → Coaches.
      </div>
    );
  }

  return <CoachBoard clients={rows} reactivations={reactivations} prefs={prefs} isAdmin={ctx.isAdmin} coachNames={coachNames} features={features} />;
}
