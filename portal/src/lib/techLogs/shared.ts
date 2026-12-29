// Tech logs: areas, labels and row types. Client-safe (no server imports).
export const KINDS = ['connection', 'workflow', 'calendar', 'user', 'funnel', 'pipeline', 'form', 'survey', 'custom_field', 'custom_value', 'tag', 'location'] as const;
export type Kind = typeof KINDS[number];
export const KIND_LABEL: Record<Kind | 'other', string> = {
  connection: 'Facebook & Instagram', workflow: 'Workflows', calendar: 'Calendars', user: 'Users', funnel: 'Funnels & websites',
  pipeline: 'Pipelines', form: 'Forms', survey: 'Surveys', custom_field: 'Custom fields', custom_value: 'Custom values',
  tag: 'Tags', location: 'Account settings', other: 'Other',
};
export const KIND_ONE: Record<Kind | 'other', string> = {
  connection: 'Connection', workflow: 'Workflow', calendar: 'Calendar', user: 'User', funnel: 'Funnel', pipeline: 'Pipeline', form: 'Form',
  survey: 'Survey', custom_field: 'Custom field', custom_value: 'Custom value', tag: 'Tag', location: 'Account settings', other: 'Other',
};

/** last_edit: the edit GHL already showed when tracking began. imported: from an Audit Logs CSV. */
export type Action = 'added' | 'edited' | 'removed' | 'reconnected' | 'last_edit' | 'imported';
export interface Change { field: string; before?: string; after?: string; added?: string[]; removed?: string[] }

export interface TechEvent {
  id: string; locationId: string; clientId: string | null; club: string; kind: Kind | 'other'; itemId: string; item: string; action: Action; changes: Change[];
  /** When it happened: GHL's own time, or when we noticed. */
  at: string; exact: boolean;
  /** Not exact: it happened after this check. */
  after: string | null;
  by: string; saves: number | null; source: 'check' | 'csv'; note: string;
}
export const CHECKS = ['access', 'leads', 'workflows', 'calendar', 'connection', 'form', 'tag', 'pipeline', 'details', 'logins'] as const;
/** change: a risky change, not part of the setup check. */
export type CheckKey = typeof CHECKS[number] | 'change';
export const CHECK_LABEL: Record<CheckKey, string> = { access: 'GHL access', leads: 'Leads arriving', workflows: 'Lead workflows', calendar: 'Calendars', connection: 'Facebook & Instagram', form: 'Ad form', tag: 'Lead tag', pipeline: 'Pipeline', details: 'Club details', logins: 'Logins', change: 'Risky change' };
export type Severity = 'high' | 'medium';
/** fixing: someone says it's fixed; the next check confirms it. ok: not a problem at this club. */
export type FlagStatus = 'open' | 'fixing' | 'ok';
export interface TechAlert {
  id: string; locationId: string; clientId: string | null; club: string; check: CheckKey; severity: Severity; title: string; message: string; status: FlagStatus;
  ownerId: string | null; openedAt: string; closedAt: string | null; /** When the cause happened, if known. */ sinceAt: string | null; note: string; by: string; notes: number;
}
export interface Staff { id: string; name: string }
export interface SetupClub { locationId: string; clientId: string | null; club: string; /** Checks we couldn't read last time. */ unread: CheckKey[] }
export interface QaSettings { ownerId: string | null; remind: boolean; remindDays: number; weekly: boolean; cc: string[]; lastResult: string; left: string[] }
export interface QaPage { alerts: TechAlert[]; clubs: SetupClub[]; staff: Staff[]; settings: QaSettings }
export interface ImpactRow { label: string; before: number; after: number }
export interface Impact { beforeDays: number; afterDays: number; rows: ImpactRow[] }
export interface WeekStats { passing: number; clubs: number; opened: number; closed: number; accepted: number; open: number; overdue: number; fixHours: number | null }
export interface WeekReview {
  week: string; now: WeekStats; prev: WeekStats | null; firstWeek: boolean; top: { title: string; check: CheckKey; clubs: number }[];
  attention: { locationId: string; club: string; high: number; medium: number; oldestDays: number }[]; repeats: { club: string; title: string; times: number }[]; owners: { ownerId: string | null; open: number; overdue: number; closed: number }[];
}
export interface TechStatus { running: boolean; lastFinishedAt: string | null; clubs: number; failed: { club: string; error: string }[]; since: string | null }
export interface TechLogsPage { events: TechEvent[]; truncated: boolean; problems: number; status: TechStatus; clubs: { id: string; name: string }[] }
