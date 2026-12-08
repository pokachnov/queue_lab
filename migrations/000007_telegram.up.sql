CREATE TABLE telegram_codes (
    user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    digest bytea UNIQUE NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE TABLE telegram_links (
    user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    chat_id bigint NOT NULL UNIQUE,
    linked_at timestamptz NOT NULL DEFAULT now(),
    muted text[] NOT NULL DEFAULT '{}'
);
CREATE TABLE telegram_sent (
    user_id uuid REFERENCES telegram_links ON DELETE CASCADE,
    item_key text NOT NULL,
    sent_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(user_id,item_key)
);
CREATE INDEX telegram_sent_age ON telegram_sent(sent_at);

CREATE FUNCTION notify_final_result() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO notification_events(user_id,group_id,session_id,kind,message)
    SELECT NEW.student_id,se.group_id,se.id,'result',
        CASE NEW.status WHEN 'passed' THEN 'Сдано · ' ELSE 'Пропуск · ' END || se.title
    FROM sessions se WHERE se.id=NEW.session_id;
    RETURN NEW;
END $$;
CREATE TRIGGER notify_final_result AFTER UPDATE OF status ON slots
FOR EACH ROW WHEN (NEW.status IN ('passed','skipped') AND OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION notify_final_result();
