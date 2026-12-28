// Coach board feature list and audiences: client-safe (no server imports), shared by
// lib/coachFeatures.ts and the superadmin settings screen.

export const AUDIENCES = ['off', 'superadmin', 'admins', 'everyone'] as const;
export type Audience = typeof AUDIENCES[number];

export const AUDIENCE_LABEL: Record<Audience, string> = {
  off: 'Off',
  superadmin: 'Only superadmins',
  admins: 'Admins & staff',
  everyone: 'Everyone (coaches too)',
};

export const COACH_FEATURES = {
  scorecard: {
    label: 'Weekly scorecard',
    description: 'Chart icon beside each club on the board, the scorecard modal, the Weekly scorecard page and its header button.',
    requires: null,
  },
  scorecard_notes: {
    label: 'Scorecard notes',
    description: 'Coaches write a note per club per week; it shows at the top of the owner email. Needs Weekly scorecard.',
    requires: 'scorecard',
  },
} as const;
export type CoachFeature = keyof typeof COACH_FEATURES;
export const FEATURE_KEYS = Object.keys(COACH_FEATURES) as CoachFeature[];
