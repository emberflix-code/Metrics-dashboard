import { requireStaffPage } from '@/lib/staffAuth';
import { ADMIN_PAGES, type Permission } from '@/lib/permissions';
import StaffShell from '@/components/staff/StaffShell';

// marketer.view: Marketing logs lives here too.
const ADMIN_AREA_PERMS = Array.from(new Set([...ADMIN_PAGES.flatMap(p => (Array.isArray(p.perm) ? p.perm : [p.perm])), 'marketer.view']).values()) as Permission[];

// Any staff login with at least one admin page permission gets in; each page
// then checks its own (lib/staffAuth.ts re-reads it from the database on every request).
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  await requireStaffPage(ADMIN_AREA_PERMS);
  return <StaffShell>{children}</StaffShell>;
}
