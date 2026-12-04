import { requireStaffPage } from '@/lib/staffAuth';

// page.tsx is a client component, so the "Create clients" check lives here.
export default async function NewClientLayout({ children }: { children: React.ReactNode }) {
  await requireStaffPage('clients.create');
  return <>{children}</>;
}
