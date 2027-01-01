// Deployed-build badge, fixed to the bottom-right corner of every page (root
// layout), except on phones, where it covered the text (staff see it in the menu). NEXT_PUBLIC_VERSION / NEXT_PUBLIC_BUILD_SHA are set at build time
// in next.config.mjs (RAILWAY_VERSION_TAG, e.g. "v1.0.218"). Clicks pass
// through it (pointer-events-none), so it never blocks a button underneath;
// z-40 keeps it above page content but below toasts (z-50) and modals.
export function versionLabel(): string {
  const version = process.env.NEXT_PUBLIC_VERSION;
  const sha = process.env.NEXT_PUBLIC_BUILD_SHA || 'dev';
  if (!version || version === sha) return `v.${sha}`;
  return `${version} (${sha})`;
}

export default function VersionBadge() {
  return (
    <div
      className="fixed bottom-3 right-3 z-40 hidden items-center gap-1.5 rounded-md border border-emerald-500/40 bg-slate-900/95 px-2.5 py-1 font-mono text-xs font-semibold text-emerald-300 shadow-lg shadow-black/40 backdrop-blur-sm pointer-events-none select-none sm:flex print:hidden"
      title="Deployed build"
    >
      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" aria-hidden />
      {versionLabel()}
    </div>
  );
}
