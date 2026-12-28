// Owner / gym email and phone from the marketing sheet, as mailto: / tel:
// links. The sheet keeps phones as bare digits (1 + 10 for US/Canada); those
// show as (555) 123-4567. Anything else shows exactly as written.

const dash = <span className="text-slate-600">—</span>;

/** '+1XXXXXXXXXX' for a North American number, else null. */
function nanp(digits: string): string | null {
  if (/^1\d{10}$/.test(digits)) return '+' + digits;
  if (/^\d{10}$/.test(digits)) return '+1' + digits;
  return null;
}

export function formatPhone(raw: string): string {
  const v = raw.trim();
  const e164 = nanp(v.replace(/\D/g, ''));
  if (!e164) return v;
  const d = e164.slice(2);
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
}

export function PhoneLink({ value }: { value: string }) {
  const v = value.trim();
  if (!v) return dash;
  const digits = v.replace(/\D/g, '');
  const href = nanp(digits) ?? (digits.length >= 7 ? digits : null);
  if (!href) return <span>{v}</span>;
  return (
    <a href={`tel:${href}`} title={`Call ${formatPhone(v)}`} onClick={e => e.stopPropagation()}
      className="text-slate-300 hover:text-blue-300 hover:underline whitespace-nowrap">{formatPhone(v)}</a>
  );
}

export function EmailLink({ value }: { value: string }) {
  const v = value.trim();
  if (!v) return dash;
  // A plain address only: no spaces, one @, and something after it.
  if (!/^[^\s@<>"]+@[^\s@<>"]+$/.test(v)) return <span className="block truncate" title={v}>{v}</span>;
  return (
    <a href={`mailto:${v}`} title={`Email ${v}`} onClick={e => e.stopPropagation()}
      className="block truncate text-slate-300 hover:text-blue-300 hover:underline">{v}</a>
  );
}
