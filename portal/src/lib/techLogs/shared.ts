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
export interface TechAlert { id: string; clientId: string | null; club: string; kind: 'connection' | 'leads'; message: string; openedAt: string; closedAt: string | null }
export interface TechStatus { running: boolean; lastFinishedAt: string | null; clubs: number; failed: { club: string; error: string }[]; since: string | null }
export interface TechLogsPage { events: TechEvent[]; truncated: boolean; alerts: TechAlert[]; status: TechStatus; clubs: { id: string; name: string }[] }
