import { redirect } from 'next/navigation';

type SearchParams = Record<string, string | string[] | undefined>;

// Moved to the admin sidebar ("Marketing logs"); old links keep working.
export default function OldMarketingLogPage({ searchParams }: { searchParams: SearchParams }) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(searchParams)) for (const x of Array.isArray(v) ? v : v ? [v] : []) qs.append(k, x);
  redirect(`/admin/marketing-logs${qs.toString() ? `?${qs}` : ''}`);
}
