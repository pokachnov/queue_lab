CREATE TABLE notification_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    group_id uuid NOT NULL REFERENCES groups ON DELETE CASCADE,
    session_id uuid REFERENCES sessions ON DELETE CASCADE,
    kind text NOT NULL,
    message text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notification_recipient ON notification_events(user_id, created_at DESC);
CREATE INDEX notification_age ON notification_events(created_at);
CREATE TABLE notification_reads (
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    item_key text NOT NULL,
    read_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(user_id,item_key)
);
CREATE INDEX notification_read_age ON notification_reads(read_at);

CREATE FUNCTION notify_session_created() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO notification_events(user_id,group_id,session_id,kind,message)
    SELECT m.student_id,NEW.group_id,NEW.id,'published',
           'Открыта запись · ' || g.name || ' · ' || NEW.title
    FROM memberships m JOIN groups g ON g.id=m.group_id
    WHERE m.group_id=NEW.group_id AND m.status='active' AND NEW.ends_at>now();
    RETURN NEW;
END $$;
CREATE TRIGGER notify_new_session AFTER INSERT ON sessions
FOR EACH ROW EXECUTE FUNCTION notify_session_created();

CREATE FUNCTION notify_membership_decision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO notification_events(user_id,group_id,kind,message)
    SELECT NEW.student_id,g.id,'decision',CASE NEW.status WHEN 'active' THEN 'Вы приняты в группу ' ELSE 'Заявка отклонена · ' END || g.name
    FROM groups g WHERE g.id=NEW.group_id;
    RETURN NEW;
END $$;
CREATE TRIGGER notify_decision AFTER UPDATE OF status ON memberships
FOR EACH ROW WHEN (OLD.status='pending' AND NEW.status IN ('active','rejected'))
EXECUTE FUNCTION notify_membership_decision();

CREATE FUNCTION notify_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO notification_events(user_id,group_id,session_id,kind,message)
    SELECT NEW.student_id,se.group_id,se.id,'revision','На доработку · ' || se.title || ' · ' || coalesce(NEW.feedback,'')
    FROM sessions se WHERE se.id=NEW.session_id;
    RETURN NEW;
END $$;
CREATE TRIGGER notify_revision_result AFTER UPDATE OF status ON slots
FOR EACH ROW WHEN (NEW.status='revision' AND OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION notify_revision();
