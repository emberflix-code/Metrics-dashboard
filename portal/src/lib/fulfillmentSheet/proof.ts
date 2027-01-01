// What shows that a lead came from our ads, strongest first. Pure, so it can be
// checked on its own. It explains the counting rules (lib/ghl.ts collectGhlLeads,
// lib/paidBooking.ts); it never decides what counts: `ours` comes from them.
export type ProofKind = 'campaign' | 'google' | 'form' | 'click' | 'page' | 'tag' | 'other';
export interface Proof { kind: ProofKind; detail: string }

export interface ProofFacts {
  ours: boolean;
  /** Campaigns (ids or names) on the contact's first and last visit and on the forms they sent. */
  campaigns: string[];
  isOurs: (campaign: string) => boolean;
  nameOf: (campaign: string) => string;
  google: boolean;
  googleCampaign?: string;
  adForm: boolean;
  adClick: boolean;
  /** Made by a GHL automation at a club whose own ad page works that way ("+automation"). */
  automation: boolean;
  /** GHL's own "source" on the contact. */
  source?: string;
}

const isId = (s: string) => /^\d{6,}$/.test(s);

export function proofOf(f: ProofFacts): Proof {
  const camps = f.campaigns.map(c => c.trim()).filter(Boolean);
  if (f.ours) {
    const mine = camps.find(f.isOurs);
    if (mine) return { kind: 'campaign', detail: f.nameOf(mine) };
    if (f.google) return { kind: 'google', detail: f.googleCampaign || '' };
    if (f.adForm) return { kind: 'form', detail: '' };
    if (f.adClick) return { kind: 'click', detail: '' };
    if (f.automation) return { kind: 'page', detail: '' };
    return { kind: 'tag', detail: '' };
  }
  const other = camps.find(c => !f.isOurs(c));
  const detail = other ? (isId(other) ? `a campaign that isn’t in our ad accounts (${other})` : `campaign “${other}”`) : f.source?.trim() ? `GHL source: ${f.source.trim()}` : '';
  return { kind: 'other', detail };
}

export const PROOF_LABEL: Record<ProofKind, string> = {
  campaign: 'Our campaign', google: 'Google Ads', form: 'Our ad form', click: 'Ad click', page: 'Our ad page', tag: 'Ad lead tag only', other: 'Not from our ads',
};
export const PROOF_HELP: Record<ProofKind, string> = {
  campaign: 'GHL recorded one of this club’s own campaigns from our ad accounts',
  google: 'They came in through a Google Ads click',
  form: 'They sent our ad form, but GHL didn’t record the campaign',
  click: 'They clicked an ad, but GHL didn’t record the campaign',
  page: 'They came through the club’s custom ad page, which doesn’t pass on the campaign',
  tag: 'They have the ad lead tag, but GHL recorded no campaign, ad form or ad click. Worth a look in GHL',
  other: 'Nothing in GHL ties them to our ads',
};
