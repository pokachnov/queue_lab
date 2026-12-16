-- A rolling queue cannot represent parallel bookings.
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM sessions WHERE stream_capacity IS NOT NULL) THEN
        RAISE EXCEPTION 'Cannot downgrade while stream sessions exist';
    END IF;
END $$;

CREATE OR REPLACE VIEW bookable_slots AS
WITH boundaries AS (
    SELECT sl.id, sl.session_id, sl.position, sl.status, sl.starts_at,
           coalesce(se.slot_duration, max(sl.ends_at - sl.starts_at) OVER (PARTITION BY sl.session_id)) AS duration, se.ends_at AS session_end,
           max(sl.position) FILTER (WHERE sl.status IN ('passed','skipped','revision'))
               OVER (PARTITION BY sl.session_id) AS last_done,
           max(sl.ends_at) FILTER (WHERE sl.status = 'booked') OVER prior AS previous_end,
           min(sl.starts_at) FILTER (WHERE sl.status = 'booked') OVER following_slots AS next_booking
    FROM slots sl JOIN sessions se ON se.id = sl.session_id
    WHERE se.ends_at > statement_timestamp()
    WINDOW prior AS (PARTITION BY sl.session_id ORDER BY sl.position ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),
           following_slots AS (PARTITION BY sl.session_id ORDER BY sl.position ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING)
), free AS (
    SELECT *, row_number() OVER (PARTITION BY session_id, next_booking ORDER BY position) - 1 AS n,
           greatest(previous_end, CASE WHEN starts_at < statement_timestamp()
               THEN date_trunc('minute', statement_timestamp()) + interval '1 minute'
               ELSE starts_at END) AS earliest
    FROM boundaries
    WHERE status = 'available' AND position > coalesce(last_done, -1)
), projected AS (
    -- Each free slot begins at its earliest possible time or after its predecessor.
    SELECT *, n * duration + max(earliest - n * duration)
               OVER (PARTITION BY session_id, next_booking ORDER BY position) AS proposed
    FROM free
)
SELECT sl.*, p.proposed AS book_at, p.proposed + p.duration AS book_end
FROM projected p JOIN slots sl ON sl.id = p.id
WHERE p.proposed + p.duration <= least(p.session_end, p.next_booking);

ALTER TABLE sessions DROP COLUMN stream_capacity;
