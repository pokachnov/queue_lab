DROP VIEW slot_offers;
DROP VIEW bookable_slots;
DROP TABLE session_waiters;
ALTER TABLE slots DROP CONSTRAINT slots_status_check;
UPDATE slots SET status='skipped' WHERE status='revision';
ALTER TABLE slots ADD CHECK (status IN ('available','booked','passed','skipped')),
    DROP COLUMN booked_for, DROP COLUMN feedback;
