'use client';

// Shared pieces of the Marketing logs page (change rows, tags, before/after panel), used by the log and the QA view.
import { useEffect, useState } from 'react';
import { byCampaign, isOmega } from '@/lib/marketingTargets';
import type { LogRow } from '@/lib/marketingLog';
import { CATEGORY_LABEL, type ChangeCategory } from '@/lib/metaActivityFormat';

export const CAT_CLS: Record<ChangeCategory, string> = {
  budget: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30',
  status: 'bg-sky-500/10 text-sky-300 border-sky-500/30',
  targeting: 'bg-amber-500/10 text-amber-300 border-amber-500/30',
  creative: 'bg-fuchsia-500/10 text-fuchsia-300 border-fuchsia-500/30',
  build: 'bg-blue-500/10 text-blue-300 border-blue-500/30',
  bidding: 'bg-violet-500/10 text-violet-300 border-violet-500/30',
  name: 'bg-slate-700/40 text-slate-300 border-slate-600',
  access: 'bg-red-500/10 text-red-300 border-red-500/30',
  audience: 'bg-teal-500/10 text-teal-300 border-teal-500/30',
  other: 'bg-slate-700/40 text-slate-300 border-slate-600',
};
export const rowKey = (r: LogRow) => `${r.accountId}:${r.eventKey}`;

export interface AssetRef { key: string; kind: 'image' | 'video'; id: string; hasThumb: boolean }
export interface TextDiff { field: string; before: string[]; after: string[]; changed: boolean }
export interface CreativeDiff {
  oldId: string | null; newId: string | null; oldOk: boolean; newOk: boolean;
  removed: AssetRef[]; added: AssetRef[]; kept: AssetRef[]; text: TextDiff[];
}

export const thumbSrc = (accountId: string, key: string) => `/api/marketer/log/creative/thumb?accountId=${accountId}&key=${encodeURIComponent(key)}`;

/** Full-size view of a saved image; click anywhere or press Esc to close. */
export function Lightbox({ src, onClose }: { src: string; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-6" role="dialog" aria-modal="true" onClick={onClose}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt="" className="max-h-full max-w-full rounded-lg shadow-2xl" />
      <button type="button" onClick={onClose} className="absolute right-4 top-4 rounded-lg bg-slate-900/80 px-3 py-1.5 text-sm text-white">Close</button>
    </div>
  );
}

/** Library image on its row (add_images / edit_images): saved copy, click to enlarge. */
export function LibraryThumb({ accountId, eventKey, onZoom, size = 'md' }: { accountId: string; eventKey: string; onZoom: (src: string) => void; size?: 'sm' | 'md' }) {
  const [failed, setFailed] = useState(false);
  const src = thumbSrc(accountId, `event:${eventKey}`);
  const box = size === 'sm' ? 'h-12 w-12' : 'h-20 w-20';
  if (failed) return <div className={`${box} flex items-center justify-center rounded-lg border border-slate-800 bg-slate-900 text-center text-[9px] leading-tight text-slate-600`} title="Meta's link to this image has expired and no copy was saved">no longer available</div>;
  return (
    <button type="button" onClick={() => onZoom(src)} className={`${box} shrink-0 overflow-hidden rounded-lg border border-slate-700 bg-slate-900 hover:border-slate-500`} title="Open full size">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt="Library image" loading="lazy" onError={() => setFailed(true)} className="h-full w-full object-cover" />
    </button>
  );
}

/** "Ad updated" before → after, side by side: images / videos and text. Loaded on first open. */
export function CreativeDiffPanel({ accountId, eventKey, onZoom }: { accountId: string; eventKey: string; onZoom: (src: string) => void }) {
  const [d, setD] = useState<CreativeDiff | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    fetch(`/api/marketer/log/creative?accountId=${accountId}&eventKey=${eventKey}`)
      .then(async res => { const j = await res.json().catch(() => ({})); if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`); return j as CreativeDiff; })
      .then(j => { if (live) setD(j); }, e => { if (live) setErr(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [accountId, eventKey]);
  if (err) return <p className="text-xs text-red-300">{err}</p>;
  if (!d) return <p className="text-xs text-slate-500">Loading the before and after from Meta…</p>;

  const tile = (a: AssetRef, state: 'removed' | 'added' | 'same') => {
    const tone = state === 'removed' ? 'border-red-500/60' : state === 'added' ? 'border-emerald-500/60' : 'border-slate-700 opacity-50';
    const tag = state === 'removed' ? <span className="rounded bg-red-500/80 px-1 text-[9px] font-semibold text-white">REMOVED</span>
      : state === 'added' ? <span className="rounded bg-emerald-500/80 px-1 text-[9px] font-semibold text-white">NEW</span> : null;
    const src = thumbSrc(accountId, a.key);
    return (
      <figure key={`${state}:${a.key}`} className={`relative w-32 rounded-lg border-2 ${tone} bg-slate-900 p-1`}>
        {a.hasThumb ? (
          <button type="button" onClick={() => onZoom(src)} className="block w-full" title="Open full size">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={src} alt="" className="h-32 w-full rounded object-cover" loading="lazy" />
          </button>
        ) : <div className="flex h-32 items-center justify-center rounded bg-slate-800 text-[10px] text-slate-500">no preview</div>}
        <div className="absolute left-2 top-2 flex gap-1">{tag}{a.kind === 'video' && <span className="rounded bg-black/70 px-1 text-[9px] text-white">▶ VIDEO</span>}</div>
      </figure>
    );
  };
  const same = d.kept;
  const beforeTiles = [...d.removed.map(a => tile(a, 'removed')), ...same.map(a => tile(a, 'same'))];
  const afterTiles = [...d.added.map(a => tile(a, 'added')), ...same.map(a => tile(a, 'same'))];
  const changedText = d.text.filter(t => t.changed);
  const nothing = d.oldOk && d.newOk && !d.removed.length && !d.added.length && !changedText.length;
  const counts = [d.removed.length && `${d.removed.length} removed`, d.added.length && `${d.added.length} added`, same.length && `${same.length} unchanged`].filter(Boolean).join(' · ');

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 text-xs">
      {(!d.oldOk || !d.newOk) && (
        <p className="mb-2 text-amber-300/90">
          {!d.oldOk && !d.newOk ? 'Meta no longer has either version of this ad, so the change can’t be shown.'
            : !d.oldOk ? 'The previous version of this ad is no longer available in Meta — only the new version is shown.'
              : 'The new version of this ad is no longer available in Meta.'}
        </p>
      )}
      {nothing && <p className="text-slate-400">Same images, videos and text — the change was to another setting (call to action, placement crops or tracking).</p>}
      {(beforeTiles.length > 0 || afterTiles.length > 0) && (
        <>
          {counts && <p className="mb-2 text-slate-400">Images &amp; videos: {counts}</p>}
          <div className="grid gap-4 lg:grid-cols-[1fr_auto_1fr]">
            <div>
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">Before</div>
              <div className="flex flex-wrap gap-2">{beforeTiles.length ? beforeTiles : <span className="text-slate-600">(not available)</span>}</div>
            </div>
            <div className="hidden items-center text-2xl text-slate-600 lg:flex">→</div>
            <div>
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">After</div>
              <div className="flex flex-wrap gap-2">{afterTiles.length ? afterTiles : <span className="text-slate-600">(not available)</span>}</div>
            </div>
          </div>
        </>
      )}
      {changedText.length > 0 && (
        <div className="mt-4 space-y-3">
          {changedText.map(t => (
            <div key={t.field}>
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">{t.field}</div>
              <div className="grid gap-2 lg:grid-cols-2">
                <div className="space-y-1">{t.before.length ? t.before.map((x, i) => (
                  <p key={i} className={`whitespace-pre-wrap rounded-lg px-2.5 py-1.5 ${t.after.includes(x) ? 'bg-slate-900 text-slate-500' : 'border border-red-500/30 bg-red-500/10 text-red-100 line-through decoration-red-400/50'}`}>{x}</p>
                )) : <p className="text-slate-600">(none)</p>}</div>
                <div className="space-y-1">{t.after.length ? t.after.map((x, i) => (
                  <p key={i} className={`whitespace-pre-wrap rounded-lg px-2.5 py-1.5 ${t.before.includes(x) ? 'bg-slate-900 text-slate-500' : 'border border-emerald-500/30 bg-emerald-500/10 text-emerald-100'}`}>{x}</p>
                )) : <p className="text-slate-600">(none)</p>}</div>
              </div>
            </div>
          ))}
        </div>
      )}
      <p className="mt-3 text-[10px] text-slate-600">Creative {d.oldId ?? '—'} → {d.newId ?? '—'} · click an image to open it full size</p>
    </div>
  );
}

/** The marketing log runs on agency time: every time and day on the page is Eastern (New York). */
export const ET = 'America/New_York';
export const fmtClock = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: ET });
export const fmtEt = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: ET });
const etKey = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: ET });
export const shortName = (s: string) => (s.includes('@') ? s.split('@')[0] : s);

export function dayLabel(d: Date): string {
  const today = etKey(new Date()), yesterday = etKey(new Date(Date.now() - 86_400_000)), k = etKey(d);
  const base = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: ET });
  return k === today ? `Today · ${base}` : k === yesterday ? `Yesterday · ${base}` : base;
}

export type Item = { kind: 'row'; r: LogRow } | { kind: 'bulk'; key: string; rows: LogRow[] };
export interface Day { day: string; label: string; count: number; items: Item[] }
/** Changes per ET day; runs of 3+ of the same change by one person on one campaign within 15 min fold into one line. */
/** Fold runs of 3+ of the same change by one person on one campaign within 15 min into one line. Rows newest first. */
export function foldBulk(rows: LogRow[], bulk: boolean): Item[] {
  const items: Item[] = [];
  const sig = (r: LogRow) => `${r.actorId}|${r.eventType}|${r.clientId ?? r.accountId}|${r.campaignId ?? ''}`;
  for (const r of rows) {
    const last = items[items.length - 1];
    const prev = !last ? null : last.kind === 'row' ? last.r : last.rows[last.rows.length - 1];
    if (bulk && last && prev && sig(prev) === sig(r) && Math.abs(new Date(prev.time).getTime() - new Date(r.time).getTime()) <= 15 * 60_000) {
      if (last.kind === 'row') items[items.length - 1] = { kind: 'bulk', key: rowKey(last.r), rows: [last.r, r] };
      else last.rows.push(r);
    } else items.push({ kind: 'row', r });
  }
  return items.flatMap((it): Item[] => (it.kind === 'bulk' && it.rows.length < 3 ? it.rows.map(r => ({ kind: 'row' as const, r })) : [it]));
}

/** Changes per ET day, newest first. */
export function groupByDay(rows: LogRow[], bulk: boolean): Day[] {
  const out: { day: string; label: string; rows: LogRow[] }[] = [];
  for (const r of rows) {
    const t = new Date(r.time);
    const k = etKey(t);
    let day = out[out.length - 1];
    if (!day || day.day !== k) { day = { day: k, label: dayLabel(t), rows: [] }; out.push(day); }
    day.rows.push(r);
  }
  return out.map(d => ({ day: d.day, label: d.label, count: d.rows.length, items: foldBulk(d.rows, bulk) }));
}

export interface ClientGroup {
  key: string; clientId: string | null; clientName: string; accountId: string;
  day: string; rows: LogRow[]; campaigns: { id: string; name: string; rows: LogRow[]; items: Item[] }[]; flagged: number; people: string[]; cats: [ChangeCategory, number][];
}
export interface ClientDay { day: string; label: string; count: number; groups: ClientGroup[]; items: Item[] }

/** Changes per ET day, then per client (the client with the latest change first); bulk edits folded inside each client. */
export function groupByClientDay(rows: LogRow[], bulk: boolean): ClientDay[] {
  return groupByDay(rows, false).map(d => {
    const dayRows = d.items.map(it => (it.kind === 'row' ? it.r : it.rows[0]));
    const by = new Map<string, LogRow[]>();
    for (const r of dayRows) {
      const k = r.clientId ?? `acct:${r.accountId}`;
      by.set(k, [...(by.get(k) ?? []), r]);
    }
    const groups = Array.from(by.entries()).map(([k, rs]): ClientGroup => {
      const cats = new Map<ChangeCategory, number>();
      for (const r of rs) cats.set(r.category, (cats.get(r.category) ?? 0) + 1);
      return {
        key: `${d.day}|${k}`, clientId: rs[0].clientId, clientName: rs[0].clientName ?? (isOmega(rs[0].accountId) ? 'Omega — no matching client' : `No client — ad account ${rs[0].accountId}`), accountId: rs[0].accountId,
        day: d.day, rows: rs, campaigns: byCampaign(rs).map(c => ({ ...c, items: foldBulk(c.rows, bulk) })), flagged: rs.filter(r => openFlags(r.flags).length).length,
        people: Array.from(new Set(rs.map(r => r.marketerEmail ?? r.actorName))),
        cats: Array.from(cats.entries()).sort((x, y) => y[1] - x[1]),
      };
    });
    return { day: d.day, label: d.label, count: d.count, groups, items: [] };
  });
}

export function bulkTitle(rows: LogRow[]): string {
  const texts = new Set(rows.map(r => r.text));
  const objects = new Set(rows.map(r => r.objectName).filter(Boolean)).size;
  const lvl = rows[0].level.toLowerCase();
  if (texts.size === 1) return `${rows[0].text}${objects > 1 ? ` — on ${objects} ${lvl}s` : ` × ${rows.length}`}`;
  return `${rows.length} ${CATEGORY_LABEL[rows[0].category].toLowerCase()} changes${objects > 1 ? ` across ${objects} ${lvl}s` : ''}`;
}

export function bulkDecision(rows: LogRow[]): string {
  if (!rows[0].clientId) return '—';
  const a = rows.filter(r => r.decision === 'approved').length, i = rows.filter(r => r.decision === 'internal').length;
  const open = rows.length - a - i;
  return [a && `${a} approved`, i && `${i} internal`, open && `${open} to review`].filter(Boolean).join(' · ') || '—';
}

/** "old → new" with the arrow and the new value emphasised. */
export function ChangeText({ text }: { text: string }) {
  const parts = text.split(' → ');
  if (parts.length !== 2) return <>{text}</>;
  return <>{parts[0]} <span className="text-slate-500">→</span> <span className="font-medium text-white">{parts[1]}</span></>;
}

/** Client › Campaign › object, under the change. */
export function Context({ r, canClients, hideObject }: { r: LogRow; canClients: boolean; hideObject: boolean }) {
  const showObject = !hideObject && r.objectName && r.objectName !== r.campaignName;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-500">
      {!r.clientName ? <span>{r.campaignName ? (isOmega(r.accountId) ? 'Omega' : 'No matching client') : 'Account-level'}</span>
        : canClients && r.clientId
          ? <a href={`/admin/clients/${r.clientId}`} className="text-slate-300 hover:text-blue-300 hover:underline">{r.clientName}</a>
          : <span className="text-slate-300">{r.clientName}</span>}
      {r.campaignName && <><span className="text-slate-700">›</span><span className="max-w-[340px] truncate" title={`Campaign: ${r.campaignName}`}>{r.campaignName}</span></>}
      {showObject && <><span className="text-slate-700">›</span><span className="max-w-[280px] truncate" title={`${r.level}: ${r.objectName}`}>{r.level}: {r.objectName}</span></>}
      {!showObject && !hideObject && !r.campaignName && r.level && <><span className="text-slate-700">›</span><span>{r.level}</span></>}
    </div>
  );
}

export function Avatar({ name }: { name: string }) {
  const n = shortName(name).replace(/[^a-zA-Z ]/g, ' ').trim().split(/\s+|(?=[A-Z])/).filter(Boolean);
  const ini = ((n[0]?.[0] ?? '?') + (n[1]?.[0] ?? '')).toUpperCase();
  let h = 0; for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold text-white" style={{ background: `hsl(${h} 45% 35%)` }} aria-hidden="true">{ini}</span>;
}

export function Who({ r }: { r: LogRow }) {
  const name = r.marketerEmail ? shortName(r.marketerEmail) : r.actorName;
  return (
    <div className="flex items-start gap-2 text-xs">
      <Avatar name={r.marketerEmail ?? r.actorName} />
      <div className="min-w-0">
        <div className="truncate text-slate-200" title={r.marketerEmail ?? r.actorName}>{name}</div>
        {r.marketerEmail && <div className="truncate text-[10px] text-slate-500">{r.actorName} in Meta</div>}
        {!r.marketerUserId && r.actorKind === 'person' && <div className="text-[10px] text-amber-300/80">not linked to a login</div>}
        {r.actorName === 'Meta automated rule' ? <div className="text-[10px] text-sky-300/80">Ads Manager rule</div>
          : r.actorKind === 'automation' && <div className="text-[10px] text-slate-400">API / automation</div>}
        {r.app && r.app !== 'Power Editor' && <div className="truncate text-[10px] text-slate-500">via {r.app}</div>}
      </div>
    </div>
  );
}

export const isLibrary = (r: LogRow) => r.eventType === 'add_images' || r.eventType === 'edit_images';

export type Flag = LogRow['flags'][number];
export const openFlags = (flags: Flag[] | undefined) => (flags ?? []).filter(f => !f.fixed && !f.hidden);
export const flagTint = (flags: Flag[] | undefined) =>
  !openFlags(flags).length ? (flags?.length ? 'shadow-[inset_3px_0_0_0_rgb(52_211_153/0.5)]' : '') : openFlags(flags).some(f => f.level === 'high') ? 'shadow-[inset_3px_0_0_0_rgb(248_113_113)]' : 'shadow-[inset_3px_0_0_0_rgb(251_191_36)]';

/** Possible-mistake tags under a change: red = likely wrong, amber = worth a look. */
/** Hide / unhide one tag; returns false (and alerts) when it didn't save. */
async function saveHidden(row: { accountId: string; eventKey: string }, code: string, hidden: boolean): Promise<boolean> {
  const res = await fetch('/api/marketer/log/flag', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accountId: row.accountId, eventKey: row.eventKey, code, hidden }) }).catch(() => null);
  if (res?.ok) return true;
  const d = await res?.json().catch(() => ({})) ?? {};
  window.alert((d as { error?: string }).error || 'Couldn’t save. Try again.');
  return false;
}

export function Flags({ flags, row, onChange }: { flags: Flag[] | undefined; row?: { accountId: string; eventKey: string }; onChange?: (flags: Flag[]) => void }) {
  if (!flags?.length) return null;
  const set = async (code: string, hidden: boolean) => {
    if (!row || !onChange) return;
    if (await saveHidden(row, code, hidden)) onChange(flags.map(f => (f.code === code ? { ...f, hidden: hidden ? 'you, just now' : undefined } : f)));
  };
  const canHide = !!row && !!onChange;
  return (
    <div className="mt-1.5 flex flex-col gap-1">
      {flags.map(f => f.hidden ? (
        <span key={f.code} className="inline-flex w-fit items-center gap-1.5 text-[11px] text-slate-500">
          <span>{f.level === 'high' ? 'Likely-mistake' : 'Check'} tag hidden by {f.hidden}</span>
          {canHide && <button type="button" onClick={() => set(f.code, false)} className="text-slate-400 hover:text-white underline-offset-2 hover:underline">Unhide</button>}
        </span>
      ) : f.fixed ? (
        <span key={f.code} className="inline-flex w-fit items-start gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/5 px-1.5 py-0.5 text-[11px] text-slate-400">
          <span aria-hidden="true" className="text-emerald-300">✓</span>
          <span><span className="line-through decoration-slate-500/60">{f.text}</span> <span className="font-semibold text-emerald-300">— {f.fixed}</span></span>
        </span>
      ) : (
        <span key={f.code} className={`inline-flex w-fit items-start gap-1 rounded-md border px-1.5 py-0.5 text-[11px] ${f.level === 'high' ? 'border-red-500/40 bg-red-500/10 text-red-200' : 'border-amber-500/40 bg-amber-500/10 text-amber-200'}`}>
          <span aria-hidden="true">{f.level === 'high' ? '⚠' : '?'}</span>
          <span><span className="font-semibold">{f.level === 'high' ? 'Likely mistake: ' : 'Check: '}</span>{f.text}{f.later && <span className="text-slate-400"> — {f.later}</span>}</span>
          {canHide && <button type="button" onClick={() => set(f.code, true)} title="Not a mistake, or already dealt with: hide this tag (you can unhide it)" className="ml-1 shrink-0 text-slate-400 hover:text-white">Hide</button>}
        </span>
      ))}
    </div>
  );
}
