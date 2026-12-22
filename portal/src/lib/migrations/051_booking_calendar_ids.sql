-- Booking calendars that count as bookings, per client (lib/bookingCalendarDetect.ts).
--   booking_calendar_ids     GHL calendar IDs; a person booked on any of them
--                            counts once per month.
--   booking_calendar_source  'sheet'    = Alloy, mirrored from the tracker sheet
--                                         (lib/bookingCalendars.ts)
--                            'detected' = suggested by detection, confirmed in admin
--                            'manual'   = picked by hand in admin
--                            'skipped'  = reviewed in admin: no booking calendar
--                            ''         = not reviewed yet
-- syncBookingCalendars never overwrites 'detected' / 'manual' / 'skipped' rows.
-- Record only — src/lib/db.ts runs the same statements idempotently at boot.

ALTER TABLE clients ADD COLUMN IF NOT EXISTS booking_calendar_ids TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE clients ADD COLUMN IF NOT EXISTS booking_calendar_source TEXT NOT NULL DEFAULT '';

-- Alloy: take the calendar ID from the tracker link (…/widget/booking/<id>).
UPDATE clients
   SET booking_calendar_ids = ARRAY[substring(booking_calendar_link from '/booking/([A-Za-z0-9]+)')],
       booking_calendar_source = 'sheet'
 WHERE booking_calendar_source = ''
   AND cardinality(booking_calendar_ids) = 0
   AND booking_calendar_link ~ '/booking/[A-Za-z0-9]+';

-- Slug links (…/widget/bookings/<slug>) resolve through the GHL cache.
UPDATE clients c
  SET booking_calendar_ids = ARRAY[g.calendar_id], booking_calendar_source = 'sheet'
 FROM ghl_calendars g
 WHERE c.booking_calendar_source = '' AND cardinality(c.booking_calendar_ids) = 0
  AND g.location_id = c.ghl_location_id AND g.missing_in_ghl_at IS NULL
  AND g.widget_slug <> '' AND g.widget_slug = substring(c.booking_calendar_link from '/bookings/([^/?#]+)');
