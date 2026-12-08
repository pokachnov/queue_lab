DROP TRIGGER notify_revision_result ON slots;
DROP TRIGGER notify_decision ON memberships;
DROP TRIGGER notify_new_session ON sessions;
DROP FUNCTION notify_revision(), notify_membership_decision(), notify_session_created();
DROP TABLE notification_reads, notification_events;
