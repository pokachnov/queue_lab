CREATE FUNCTION enforce_membership_subject()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    discipline uuid;
BEGIN
    IF NEW.status = 'active' THEN
        PERFORM 1
        FROM users
        WHERE id = NEW.student_id
        FOR UPDATE;

        SELECT subject_id
        INTO discipline
        FROM groups
        WHERE id = NEW.group_id;

        IF EXISTS (
            SELECT 1
            FROM memberships AS m
            JOIN groups AS g ON g.id = m.group_id
            WHERE m.student_id = NEW.student_id
              AND m.status = 'active'
              AND g.subject_id = discipline
              AND m.group_id <> NEW.group_id
        ) THEN
            RAISE EXCEPTION 'Student already belongs to a group for this subject';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER memberships_subject
BEFORE INSERT OR UPDATE ON memberships
FOR EACH ROW
EXECUTE FUNCTION enforce_membership_subject();

CREATE UNIQUE INDEX slots_session_position
    ON slots (session_id, position);
