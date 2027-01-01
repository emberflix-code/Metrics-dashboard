// Notifications: names shared by the page and the server (no server imports).
export const NOTICE_LABEL = {
  no_dashboard: 'Active on monday, no dashboard',
  google_missing: 'Google ads not on the dashboard',
  meta_missing: 'Meta ads not on the dashboard',
  running_off: 'Ads running, off on monday',
  launching: 'Launching soon, no dashboard',
  monday_numbers: 'Numbers typed on monday don’t match',
} as const;
export type NoticeKind = keyof typeof NOTICE_LABEL;
export const NOTICE_KINDS = Object.keys(NOTICE_LABEL) as NoticeKind[];

export interface NoticeRow {
  key: string; kind: NoticeKind; title: string; detail: string; href: string; action: string;
  openedAt: string; closedAt: string | null; hiddenBy: string; hiddenAt: string | null;
}
export interface NoticesPage { open: NoticeRow[]; hidden: NoticeRow[]; fixed: NoticeRow[]; checkedAt: string | null; running: boolean; problems: string[] }
