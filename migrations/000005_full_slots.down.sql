CREATE OR REPLACE VIEW bookable_slots AS
SELECT sl.*, CASE WHEN starts_at < now()
    THEN date_trunc('minute', now()) + interval '1 minute'
    ELSE starts_at END AS book_at, ends_at AS book_end
FROM slots sl
WHERE status = 'available' AND ends_at > CASE WHEN starts_at < now()
    THEN date_trunc('minute', now()) + interval '1 minute' ELSE starts_at END;
ALTER TABLE sessions DROP COLUMN slot_duration;
