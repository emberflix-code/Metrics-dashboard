import { requireStaffPage } from '@/lib/staffAuth';
import PreviewsClient from './PreviewsClient';

export const dynamic = 'force-dynamic';

export default async function PreviewsPage() {
  await requireStaffPage('sync.run');
  return (
    <div className="p-6">
      <div className="max-w-7xl mx-auto">
        <h1 className="text-xl font-bold text-white">Blurry previews</h1>
        <p className="text-sm text-slate-400 mt-0.5 max-w-3xl">
          Creative previews stored smaller than 600px (they look blurry on the dashboard) or not stored at all.
          Fixing one downloads the full-size copy from Meta and replaces it; a preview is never replaced by a smaller one.
          Meta no longer serves some old or cross-account videos, so those can&apos;t be fixed.
        </p>
        <PreviewsClient />
      </div>
    </div>
  );
}
