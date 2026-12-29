/**
 * Read-only: Bookings and SPS (Paid / Total) per Alloy location for a month, with every entry behind them, for the GMN
 * Marketing Report. Counts come from the dashboard's own code (src/lib/calendarBookings.ts, src/lib/paidBooking.ts), so
 * the report and the dashboard cards always agree: one per person per month, cancelled included, staff entries left out,
 * Paid = came from our own campaigns (Bradley, 2026-12-30). Reads our nightly GHL copy: run it after the month has ended
 * AND the nightly copy of the 1st has run.
 *   railway run --service Metrics-dashboard npx --yes tsx scripts/monthly-report/_alloy_month_paid.ts 2026-12 <outFile>
 * Then: python scripts/monthly-report/_apply_paid.py <outFile> <report>.payload.json [<report>.xlsx]
 */
import './_readonly_db'
import { writeFileSync } from 'fs'
import { query } from '../../src/lib/db'
import { decrypt } from '../../src/lib/crypto'
import { dayInTimezone, parseLeadsTags, resolveGhlTimezone, touchCampaigns } from '../../src/lib/ghl'
import { getCalendarBookings, type CalendarBookingRow } from '../../src/lib/calendarBookings'
import { ourCampaigns } from '../../src/lib/ghlOurCampaigns'

const [MONTH, OUT] = [process.argv[2] || '', process.argv[3] || '']
if (!/^\d{4}-\d{2}$/.test(MONTH) || !OUT) throw new Error('usage: _alloy_month_paid.ts YYYY-MM <outFile>')
const [y, m] = MONTH.split('-').map(Number)
const SINCE = `${MONTH}-01`, UNTIL = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
const norm = (s: string) => (s || '').trim().toLowerCase().replace(/\s+/g, ' ')
const digits = (s: string) => (s || '').replace(/\D/g, '').slice(-10)

interface Contact { contact_id: string; name: string; email: string; phone: string; tags: string[]; source: string; date_added: Date | null; a: any; la: any; forms: { form_id: string; campaign: string }[] }

/** Why someone who isn't paid isn't, in words, for the report's click-through list. */
function whyNot(c: Contact | undefined, tagged: boolean, others: string[]): { via: 'other_form' | 'no_form'; viaNote: string } {
  if (!c) return { via: 'no_form', viaNote: 'Lead named in the appointment is not a contact in GoHighLevel' }
  const via = c.forms.length ? 'other_form' as const : 'no_form' as const
  const has = (re: RegExp) => c.tags.some(t => re.test(t.toLowerCase()))
  const med = String(c.a?.medium || c.la?.medium || '').toLowerCase(), src = c.source || ''
  if (others.length) return { via, viaNote: `${tagged ? 'Has the ad-lead tag, but the' : 'The'} campaign is not in our ad accounts ("${others[0]}")` }
  if (tagged) return { via, viaNote: 'Has the ad-lead tag, but no campaign, ad form or ad click on record' }
  if (has(/current member|active membership|mb purchase|^joined/)) return { via, viaNote: 'Existing member' }
  if (has(/reactivation/)) return { via, viaNote: 'Reactivation list (old lead re-contacted)' }
  if (med === 'csv_import' || has(/raffle|event|expo/)) return { via, viaNote: `Imported list / event${src ? ` (${src})` : ''}` }
  if (has(/national/) || /national/i.test(src)) return { via, viaNote: 'National (corporate) lead, not our local ads' }
  if (c.forms.length) return { via, viaNote: 'Only another form (club website, QR code or other ads)' }
  if (med === 'manual' || has(/name via lookup|caller name/)) return { via, viaNote: 'Added by hand / from a phone call' }
  if (med === 'conversation') return { via, viaNote: 'Came in through a message / text conversation' }
  if (/intro|starting point|call booking|calendly|schedule/i.test(src)) return { via, viaNote: `Booked straight on the calendar ("${src}"), no form` }
  return { via, viaNote: 'No ad source recorded in GoHighLevel' }
}

async function main() {
  // One dashboard per name: the active one first (an inactive duplicate shares the name and the calendar).
  const clients = await query<any>(
    `SELECT DISTINCT ON (name) id, name, active, btrim(COALESCE(ghl_location_id, '')) AS loc, COALESCE(ghl_token_enc, '') AS token, COALESCE(ghl_leads_tag, '') AS tag, booking_calendar_ids AS cals
       FROM clients WHERE name ILIKE 'alloy%' AND name NOT ILIKE 'alloy ops%' AND name NOT ILIKE '%test%' AND NOT is_rollup
      ORDER BY name, active DESC, (btrim(COALESCE(ghl_location_id, '')) <> '') DESC`)
  const rows: Record<string, any> = {}
  const one = async (c: any) => {
    if (!c.loc) { rows[c.name] = { status: 'no GHL connection' }; return }
    let token = ''
    try { token = decrypt(c.token).trim() } catch { /* only the timezone lookup needs it */ }
    const tz = await resolveGhlTimezone(token, c.loc, async () => { rows[c.name] = { tzGuessed: true }; return 'America/Chicago' })
    const guessed = rows[c.name]?.tzGuessed
    const r = await getCalendarBookings({ locationId: c.loc, leadsTag: c.tag, bookingCalendarIds: c.cals || [] }, SINCE, UNTIL, tz)
    if (!r.synced) { rows[c.name] = { status: 'not in the nightly GHL copy' }; return }
    const [copy] = await query<any>(`SELECT appointments_synced_at AS at FROM ghl_cache_state WHERE location_id = $1`, [c.loc])
    const copiedTo = dayInTimezone(new Date(copy.at).toISOString(), tz)
    const status = r.bookings.total === null ? 'no booking calendar on the dashboard' : 'ok'
    const { keys } = await ourCampaigns(c.id)
    const isOurs = (k: string) => keys.has(k.trim()) || keys.has(k.trim().toLowerCase())
    const names = Array.from(new Set([...r.bookings.rows, ...r.sps.rows].map(x => norm(x.name))))
    const contacts = names.length ? await query<Contact>(
      `SELECT contact_id, btrim(first_name || ' ' || last_name) AS name, lower(email) AS email, phone, COALESCE(tags, '{}') AS tags, COALESCE(source, '') AS source, date_added, attribution AS a, last_attribution AS la,
              COALESCE((SELECT jsonb_agg(DISTINCT jsonb_build_object('form_id', f.form_id, 'campaign', COALESCE(f.event_data->'url_params'->>'utm_campaign', '')))
                 FROM ghl_form_submissions f WHERE f.location_id = c.location_id AND f.contact_id = c.contact_id), '[]') AS forms
         FROM ghl_contacts c WHERE location_id = $1 AND lower(regexp_replace(btrim(btrim(first_name) || ' ' || btrim(last_name)), '\\s+', ' ', 'g')) = ANY($2)`, [c.loc, names]) : []
    const byName = new Map<string, Contact[]>()
    for (const k of contacts) byName.set(norm(k.name), [...(byName.get(norm(k.name)) || []), k])
    const camps = (k: Contact) => [...touchCampaigns(k.a, k.la), ...k.forms.map(f => f.campaign)].map(x => x.trim()).filter(Boolean)
    // campaign and ad ids -> names
    const ids = Array.from(new Set(contacts.flatMap(camps).filter(x => /^\d{8,}$/.test(x)))), adIds = Array.from(new Set(contacts.flatMap(k => [k.a?.adId, k.la?.adId]).filter(Boolean).map(String)))
    const [cn, an] = await Promise.all([
      ids.length ? query<any>(`SELECT DISTINCT ON (campaign_id) campaign_id AS id, campaign_name AS n FROM meta_daily_insights WHERE level = 'campaign' AND campaign_id = ANY($1) ORDER BY campaign_id, date DESC`, [ids]) : [],
      adIds.length ? query<any>(`SELECT DISTINCT ON (entity_id) entity_id AS id, ad_name AS n FROM meta_daily_insights WHERE level = 'ad' AND entity_id = ANY($1) ORDER BY entity_id, date DESC`, [adIds]) : [],
    ])
    const campName = new Map(cn.map((x: any) => [x.id, x.n])), adName = new Map(an.map((x: any) => [x.id, x.n]))
    const include = parseLeadsTags(c.tag)
    const tagged = (k: Contact) => k.tags.some(t => include.some(b => t.toLowerCase().trim() === b || t.toLowerCase().trim().startsWith(`${b} `)))
    const entry = (x: CalendarBookingRow) => {
      const same = byName.get(norm(x.name)) || []
      const mine = same.filter(k => (x.email && k.email === x.email.toLowerCase()) || (x.phone && digits(k.phone) === digits(x.phone)))
      const pool = mine.length ? mine : same
      const k = pool.find(p => camps(p).some(isOurs)) || pool.find(tagged) || pool[0]
      const ours = k ? camps(k).find(isOurs) : undefined
      const base = { name: x.name, date: x.day, calendar: x.calendar, status: x.status }
      if (x.paid) return { ...base, adLead: !!k && tagged(k), campaign: ours ? campName.get(ours) || ours : null, ad: ours && k ? adName.get(String(k.a?.adId)) || adName.get(String(k.la?.adId)) || null : null }
      const others = k ? camps(k).filter(z => !isOurs(z)).map(z => campName.get(z) || z) : []
      // adLead false on purpose when the tag doesn't make them ours: the page reads adLead as "paid ad lead"
      return { ...base, adLead: false, campaign: null, ad: null, ...whyNot(k, !!k && tagged(k), others) }
    }
    const list = (s: CalendarBookingRow[]) => [...s].reverse().map(entry)
    const paidPeople = Array.from(new Set(r.bookings.rows.filter(x => x.paid).map(x => norm(x.name))))
    const added = (n: string) => { const d = (byName.get(n) || []).map(k => k.date_added).filter(Boolean).map(d => +new Date(d as Date)); return d.length ? dayInTimezone(new Date(Math.min(...d)).toISOString(), tz).slice(0, 7) : '' }
    rows[c.name] = {
      status, active: c.active, tz, copiedTo, ...(guessed ? { tzGuessed: true } : {}),
      bookings: r.bookings.total, bookingsPaid: r.bookings.paid, spsPaid: r.sps.paid, spsTotal: r.sps.total,
      bookingsPaidFromMonthLeads: r.bookings.total === null ? null : paidPeople.filter(n => added(n) === MONTH).length,
      bookingDetails: list(r.bookings.rows), spsDetails: list(r.sps.rows),
    }
  }
  let i = 0; const failed: string[] = []
  await Promise.all(Array.from({ length: 4 }, async () => { while (i < clients.length) { const c = clients[i++]; try { await one(c) } catch (e: any) { failed.push(`${c.name}: ${e.message}`) } } }))
  if (failed.length) { console.error('FAILED, nothing written:\n' + failed.join('\n')); process.exit(1) }
  writeFileSync(OUT, JSON.stringify({ month: MONTH, generatedAt: new Date().toISOString(), rows }))
  const all = Object.values(rows), sum = (k: string) => all.reduce((s, r) => s + (r[k] || 0), 0)
  for (const [n, r] of Object.entries(rows).sort()) if (r.status !== 'ok' || r.tzGuessed) console.log(`${n}: ${r.status}${r.tzGuessed ? ' (timezone guessed: America/Chicago)' : ''}`)
  const early = Object.entries(rows).filter(([, r]) => r.copiedTo && r.copiedTo <= UNTIL)
  if (early.length) console.log(`NOT THE FULL MONTH: our GHL copy is from ${UNTIL} or before for ${early.length} locations (${early.slice(0, 5).map(([n, r]) => `${n} ${r.copiedTo}`).join('; ')}${early.length > 5 ? '; …' : ''}). Re-run after the next nightly copy.`)
  console.log(`${MONTH}: ${all.length} locations | bookings paid ${sum('bookingsPaid')} / total ${sum('bookings')} | SPS paid ${sum('spsPaid')} / total ${sum('spsTotal')} | paid from this month's leads ${sum('bookingsPaidFromMonthLeads')}`)
  process.exit(0)
}
main().catch(e => { console.error(e); process.exit(1) })
