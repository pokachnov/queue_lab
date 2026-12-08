ALTER TABLE slots ADD COLUMN booked_for timestamptz, ADD COLUMN feedback text;
UPDATE slots SET booked_for = starts_at WHERE status = 'booked';
ALTER TABLE slots DROP CONSTRAINT slots_status_check,
    ADD CHECK (status IN ('available','booked','passed','skipped','revision'));

CREATE TABLE session_waiters (
    ticket bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    session_id uuid NOT NULL REFERENCES sessions ON DELETE CASCADE,
    student_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    UNIQUE (session_id, student_id)
);

-- A running free interval can be booked from the next full minute to its end.
CREATE VIEW bookable_slots AS
SELECT sl.*, CASE WHEN starts_at < now()
    THEN date_trunc('minute', now()) + interval '1 minute'
    ELSE starts_at END AS book_at
FROM slots sl
WHERE status = 'available' AND ends_at > CASE WHEN starts_at < now()
    THEN date_trunc('minute', now()) + interval '1 minute' ELSE starts_at END;

CREATE VIEW slot_offers AS
WITH free AS (
    SELECT id, session_id, row_number() OVER (PARTITION BY session_id ORDER BY position) AS n
    FROM bookable_slots
), waiting AS (
    SELECT w.session_id, w.student_id,
        row_number() OVER (PARTITION BY w.session_id ORDER BY w.ticket) AS n
    FROM session_waiters w
    JOIN sessions se ON se.id = w.session_id
    JOIN memberships m ON m.group_id = se.group_id AND m.student_id = w.student_id AND m.status = 'active'
)
SELECT free.id AS slot_id, waiting.student_id
FROM free JOIN waiting USING (session_id, n);
