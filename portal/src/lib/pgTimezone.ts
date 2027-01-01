// GHL still returns old zone names (US/Central) that production Postgres rejects
// with "time zone ... not recognized". Any GHL zone that goes into SQL
// (AT TIME ZONE $n) must pass through pgTimezone(). JavaScript dates (Intl)
// accept the old names, so they need no conversion.
const PG_TZ: Record<string, string> = {
  'US/Eastern': 'America/New_York', 'US/Central': 'America/Chicago', 'US/Mountain': 'America/Denver', 'US/Pacific': 'America/Los_Angeles',
  'US/Arizona': 'America/Phoenix', 'US/Alaska': 'America/Anchorage', 'US/Hawaii': 'Pacific/Honolulu', 'US/Michigan': 'America/Detroit',
  'US/East-Indiana': 'America/Indiana/Indianapolis', 'America/Indianapolis': 'America/Indiana/Indianapolis', 'America/Louisville': 'America/Kentucky/Louisville',
  'Canada/Pacific': 'America/Vancouver', 'Canada/Mountain': 'America/Edmonton', 'Canada/Central': 'America/Winnipeg', 'Canada/Eastern': 'America/Toronto',
};

export function pgTimezone(timezone: string): string {
  return PG_TZ[timezone] ?? timezone;
}
