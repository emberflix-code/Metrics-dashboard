// monday client board (3994169618) groups and columns, and the active rule.
// Own module so lib/coach/scope.ts can use it without importing board.ts (which imports scope).
export const MONDAY_GROUP = { pt: 'new_group69806__1', membership: 'new_group91854', ghlPps: 'challenge_ghl_pps_mkkmccd0', google: 'group_mm12wwb2' };
export const MONDAY_COL = {
  coach: 'people_mkkb1wrz', budget: 'ad_spend__monthly_', offer: 'current_play', offerText: 'text_mm418dxe', cpl: 'numeric', trend: 'color4',
  lastCpl: 'numeric7', lastTrend: 'color42', spend: 'numbers_mkkz12tm', leads: 'numbers_mkkz8byr', build: 'build_status', clientStatus: 'color_mm5nb1aa',
  launch: 'date41', goodToLaunch: 'checkbox_mkky7n3a',
};
const NOT_ACTIVE = new Set(['', 'campaign off', 'not ready to go live']);
/** Does this Build Status count as an active client? */
export const isActiveBuild = (status: string | undefined) => !NOT_ACTIVE.has((status || '').trim().toLowerCase());
