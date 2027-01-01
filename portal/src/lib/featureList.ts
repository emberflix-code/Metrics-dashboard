// Feature access list and audiences: client-safe (no server imports), shared by
// lib/features.ts and the superadmin Feature access screen in Settings.

export const AUDIENCES = ['off', 'superadmin', 'admins', 'everyone'] as const;
export type Audience = typeof AUDIENCES[number];

export const AUDIENCE_LABEL: Record<Audience, string> = {
  off: 'Off',
  superadmin: 'Only superadmins',
  admins: 'Admins & staff',
  everyone: 'Everyone (coaches too)',
};

// Each feature is also limited by the page's own permission (e.g. Coach board):
// the audience only narrows who of those people get it.
export const FEATURES = {
  fulfillment_sheet: {
    label: 'Fulfillment sheet',
    description: 'The Fulfillment sheet page (clubs by cost-per-lead tier from monday.com), its links on the coach board and in the admin menu, and the monday.com section in Settings for admins who manage tokens. Coaches see only their own clubs.',
    requires: null,
  },
  gmn_fulfillment: {
    label: 'GMN Fulfillment dashboard',
    description: 'The GMN Fulfillment dashboard page: every client’s spend, leads and cost per lead counted from our own data by day, week or month, and where monday.com is different. Separate from the Fulfillment sheet. Coaches see only their own clubs.',
    requires: null,
  },
  client_check: {
    label: 'Client check',
    description: 'Admin page comparing the active clients on monday.com with the dashboards here, and listing dashboards that aren’t fully set up. Uses the monday.com token.',
    requires: null,
  },
  notifications: {
    label: 'Notifications',
    description: 'Bell in the admin menu and its page: active clients on monday.com with no dashboard, Google or Meta ads that no dashboard shows, ads still running for a client that is off on monday.com, and daily numbers typed on monday.com that don’t match the Fulfillment sheet or the real ad spend. Checked every hour. Uses the monday.com token and the portal’s Google account.',
    requires: null,
  },
  tech_logs: {
    label: 'Tech logs',
    description: 'Admin page with the history of what changed in each club’s GHL account (workflows, calendars, users, connections…), and alerts when Facebook/Instagram disconnects or leads stop reaching GHL. Needs the Monitoring permission.',
    requires: null,
  },
  message_logs: {
    label: 'Messaging logs',
    description: 'Admin page with every club’s texts, calls and emails with its leads and members: who sent them, who is still waiting for a reply, and reply times. Needs the Messaging logs permission.',
    requires: null,
  },
  build_dashboard: {
    label: 'Build dashboard',
    description: 'Build dashboard button and page: makes a client dashboard from its monday.com details, updates existing clients from monday.com, and leads into Connect GHL. Each part still needs its own permission (create clients, edit settings). Uses the monday.com token.',
    requires: null,
  },
  scorecard: {
    label: 'Client’s Weekly Scorecard',
    description: 'Chart icon beside each club on the coach board, the scorecard modal, and the Client’s Weekly Scorecard page.',
    requires: null,
  },
  scorecard_notes: {
    label: 'Scorecard notes',
    description: 'Coaches write a note per club per week; it shows at the top of the owner email. Needs Client’s Weekly Scorecard.',
    requires: 'scorecard',
  },
  forecast: {
    label: 'Lead forecast (coach board)',
    description: 'Forecast Leads and Forecast CPL columns on the coach board (next month, as a range) and the panel with each club’s next 8 weeks and how the forecast is worked out. Built from the Seasonality numbers. Never shown to clients.',
    requires: null,
  },
  seasonality: {
    label: 'Seasonality',
    description: 'Admin page with each club’s numbers per month (spend, leads, bookings, sales) that the season pattern and forecasts are built from, and the button that recounts them. Internal only: never shown to clients.',
    requires: null,
  },
} as const;
export type Feature = keyof typeof FEATURES;
export const FEATURE_KEYS = Object.keys(FEATURES) as Feature[];
