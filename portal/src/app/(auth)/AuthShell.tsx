import Image from 'next/image';

/** Logo + title frame shared by the password pages (same look as /login). */
export default function AuthShell({ subtitle, children }: { subtitle: string; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <div className="mx-auto mb-4 w-32 h-32 relative">
            <Image src="/gmn.png" alt="GMN Logo" fill className="object-contain" priority />
          </div>
          <h1 className="text-xl font-bold text-white">GMN Ads Portal</h1>
          <p className="text-sm text-slate-400 mt-1">{subtitle}</p>
        </div>
        {children}
      </div>
    </div>
  );
}
