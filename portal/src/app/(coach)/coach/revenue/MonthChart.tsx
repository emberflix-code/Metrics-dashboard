'use client';

import { useEffect, useRef, useState } from 'react';
import type { MonthNumbers } from '@/lib/revenue/calc';
import s from './revenue.module.css';

// Set in revenue.module.css.
export const RETAINERS = 'var(--s1)';
export const UPFRONT = 'var(--s2)';

const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortMonth = (ym: string) => `${SHORT[Number(ym.slice(5)) - 1]} ${ym.slice(2, 4)}`;

/** Round axis steps from 0 up to at least `max`. */
function ticks(max: number, count: number): number[] {
  if (!(max > 0)) return [0, 1];
  const raw = max / count, mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find(n => n * mag >= raw) ?? 10) * mag;
  return Array.from({ length: Math.ceil(max / step - 1e-9) + 1 }, (_, i) => i * step);
}

export interface TipLine { value: string; label: string; color?: string }

interface Props {
  rows: MonthNumbers[];
  /** Months outside the pick are faded. */
  from: string; to: string;
  kind: 'bars' | 'line';
  /** Line charts: the value, or null for a month with nothing to show. */
  value?: (r: MonthNumbers) => number | null;
  axis: (v: number) => string;
  tip: (r: MonthNumbers) => TipLine[];
  label: string;
  height?: number;
}

/** Monthly chart: stacked bars (retainers + upfront sales) or one line. Hover, or focus and use the arrow keys, to read a month. */
export default function MonthChart({ rows, from, to, kind, value, axis, tip, label, height = 220 }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Right margin: room for half of the last month's label when columns are narrow.
  const m = { t: 12, r: width > 900 ? 8 : 20, b: 26, l: 50 };
  const val = (r: MonthNumbers) => (kind === 'bars' ? r.recurring + r.upfront : value?.(r) ?? null);
  const plotW = Math.max(0, width - m.l - m.r), plotH = height - m.t - m.b;
  const step = rows.length ? plotW / rows.length : 0;
  const yTicks = ticks(Math.max(0, ...rows.map(r => val(r) ?? 0)), 4);
  const top = yTicks[yTicks.length - 1];
  const x = (i: number) => m.l + step * (i + 0.5);
  const y = (v: number) => m.t + plotH * (1 - v / top);
  const every = Math.max(1, Math.ceil(rows.length / Math.max(1, Math.floor(plotW / 48))));
  const shade = (r: MonthNumbers) => (r.ym < from || r.ym > to ? 0.3 : r.inProgress ? 0.45 : 1);
  const bw = Math.min(64, step * 0.78);

  // A month with nothing to show breaks the line instead of being drawn as 0.
  const runs: number[][] = [];
  if (kind === 'line') rows.forEach((r, i) => {
    if (val(r) === null) return;
    const last = runs[runs.length - 1];
    if (last && last[last.length - 1] === i - 1) last.push(i); else runs.push([i]);
  });

  const bar = (bx: number, by: number, h: number, fill: string, opacity: number, round: boolean) => {
    if (h <= 0) return null;
    const r = round ? Math.min(4, h, bw / 2) : 0;
    return <path style={{ fill }} d={`M${bx},${by + h}V${by + r}Q${bx},${by} ${bx + r},${by}H${bx + bw - r}Q${bx + bw},${by} ${bx + bw},${by + r}V${by + h}Z`} opacity={opacity} />;
  };

  const move = (clientX: number) => {
    const left = box.current?.getBoundingClientRect().left ?? 0;
    setAt(step ? Math.max(0, Math.min(rows.length - 1, Math.floor((clientX - left - m.l) / step))) : null);
  };
  const hover = at !== null ? rows[at] : undefined;
  // Keeps the tooltip beside the bar, not over it.
  const bwOr = (gap: number) => (kind === 'bars' ? bw / 2 : 0) + gap;

  return (
    <div ref={box} className={s.chart} style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={`${label}. The same numbers are in the table under the charts.`} tabIndex={0}
          onPointerMove={e => move(e.clientX)} onPointerDown={e => move(e.clientX)} onPointerLeave={() => setAt(null)}
          onFocus={() => setAt(a => a ?? rows.length - 1)} onBlur={() => setAt(null)}
          onKeyDown={e => {
            const d = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
            if (d) { e.preventDefault(); setAt(a => Math.max(0, Math.min(rows.length - 1, (a ?? rows.length - 1) + d))); }
          }}>
          {yTicks.map(t => (
            <g key={t}>
              <line x1={m.l} x2={width - m.r} y1={y(t)} y2={y(t)} style={{ stroke: t ? 'var(--grid)' : 'var(--axis)' }} />
              <text x={m.l - 8} y={y(t)} dy="0.32em" textAnchor="end">{axis(t)}</text>
            </g>
          ))}
          {rows.map((r, i) => (rows.length - 1 - i) % every === 0 && (
            <text key={r.ym} x={x(i)} y={height - 6} textAnchor="middle">{shortMonth(r.ym)}</text>
          ))}
          {at !== null && kind === 'line' && <line x1={x(at)} x2={x(at)} y1={m.t} y2={m.t + plotH} style={{ stroke: 'var(--axis)' }} />}
          {at !== null && kind === 'bars' && <rect x={m.l + step * at} y={m.t} width={step} height={plotH} rx={6} style={{ fill: 'var(--hover)' }} />}
          {kind === 'bars' && rows.map((r, i) => {
            const a = y(r.recurring), b = y(r.recurring + r.upfront), gap = r.upfront > 0 && r.recurring > 0 ? 2 : 0;
            return (
              <g key={r.ym}>
                {bar(x(i) - bw / 2, a, y(0) - a, RETAINERS, shade(r), r.upfront <= 0)}
                {bar(x(i) - bw / 2, b, a - b - gap, UPFRONT, shade(r), true)}
              </g>
            );
          })}
          {runs.map(run => <path key={run[0]} d={run.map((i, n) => `${n ? 'L' : 'M'}${x(i)},${y(val(rows[i])!)}`).join('')} fill="none" style={{ stroke: RETAINERS }} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />)}
          {runs.flat().map(i => (
            <g key={rows[i].ym}>
              {(at === i || shade(rows[i]) === 1) && <circle cx={x(i)} cy={y(val(rows[i])!)} r={at === i ? 7 : 6} style={{ fill: 'var(--panel)' }} />}
              <circle cx={x(i)} cy={y(val(rows[i])!)} r={at === i ? 5 : shade(rows[i]) === 1 ? 4 : 3} style={{ fill: RETAINERS }} opacity={shade(rows[i])} />
            </g>
          ))}
        </svg>
      )}
      {hover && at !== null && (
        <div className={s.tip} style={x(at) > width / 2 ? { right: width - x(at) + bwOr(12), top: m.t } : { left: x(at) + bwOr(12), top: m.t }}>
          <b>{hover.month}{hover.inProgress ? ' (in progress)' : ''}</b>
          {tip(hover).map(l => <p key={l.label}>{l.color && <i style={{ background: l.color }} />}{l.label} {l.value}</p>)}
        </div>
      )}
    </div>
  );
}
