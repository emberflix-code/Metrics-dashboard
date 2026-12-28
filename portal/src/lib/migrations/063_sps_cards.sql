-- Bookings + SPS cards on the client dashboard, counted from the GHL calendars
-- like the Alloy monthly report (lib/calendarBookings.ts). Replaces the
-- tag-based Bookings card (show_bookings) wherever it shows.
--   off   = nobody
--   coach = only our staff viewing the dashboard as the client
--   all   = the client too
ALTER TABLE clients ADD COLUMN IF NOT EXISTS sps_cards_mode TEXT NOT NULL DEFAULT 'off' CHECK (sps_cards_mode IN ('off', 'coach', 'all'));
