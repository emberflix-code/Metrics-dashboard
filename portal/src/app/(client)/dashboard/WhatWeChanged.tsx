import type { ClientChange } from '@/lib/marketingLog';

// "What we changed": the Meta changes the agency approved for this client, in
// the wording an admin wrote (never the raw log). Server-rendered; only shown
// when the client's switch is on and at least one change is approved.
export default function WhatWeChanged({ changes }: { changes: ClientChange[] }) {
  return (
    <section className="max-w-[1600px] mx-auto w-full px-4 sm:px-6 pb-8">
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
        <h2 className="text-sm font-semibold text-white">What we changed</h2>
        <p className="text-xs text-slate-500 mt-0.5">Recent updates your marketing team made to your ads.</p>
        <ul className="mt-3 divide-y divide-slate-800/70">
          {changes.map((c, i) => (
            <li key={i} className="flex gap-4 py-2 text-sm">
              <span className="w-24 shrink-0 text-xs text-slate-500 pt-0.5">
                {new Date(c.time).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' })}
              </span>
              <span className="text-slate-200">{c.text}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
