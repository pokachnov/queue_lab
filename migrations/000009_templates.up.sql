CREATE TABLE session_templates (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    group_id uuid NOT NULL REFERENCES groups ON DELETE CASCADE,
    name text NOT NULL,
    settings jsonb NOT NULL,
    UNIQUE(owner_id, name)
);
