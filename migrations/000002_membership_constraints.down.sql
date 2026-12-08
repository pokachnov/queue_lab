DROP INDEX IF EXISTS slots_session_position;
DROP TRIGGER IF EXISTS memberships_subject ON memberships;
DROP FUNCTION IF EXISTS enforce_membership_subject();
