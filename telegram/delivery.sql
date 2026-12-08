WITH bindings AS (
    SELECT l.*,u.role FROM telegram_links l JOIN users u ON u.id=l.user_id
), candidates AS (
    SELECT recipient.user_id,recipient.chat_id,f.key,f.kind,f.message
    FROM bindings recipient CROSS JOIN LATERAL (
        /* PERSONAL_FEED */
        SELECT key,kind,message FROM feed
        WHERE kind NOT IN ('requests','today') AND (kind NOT IN ('published','revision','decision','result') OR at >= recipient.linked_at)
        UNION ALL
        SELECT key,kind,message FROM feed WHERE kind='requests' AND recipient.role='teacher'
    ) f
    UNION ALL
    SELECT b.user_id,b.chat_id,'day:'||se.id,'today','Сегодня защита · '||se.title||' · '||
        to_char(sl.starts_at AT TIME ZONE 'Europe/Moscow','HH24:MI')||' МСК.'
    FROM bindings b JOIN slots sl ON sl.student_id=b.user_id AND sl.status='booked'
    JOIN sessions se ON se.id=sl.session_id JOIN memberships m ON m.student_id=b.user_id AND m.group_id=se.group_id AND m.status='active'
    WHERE b.role='student' AND sl.ends_at>now() AND now() >= CASE
        WHEN (se.starts_at AT TIME ZONE 'Europe/Moscow')::time < time '09:00' THEN se.starts_at-interval '1 hour'
        ELSE (date_trunc('day',se.starts_at AT TIME ZONE 'Europe/Moscow')+interval '9 hours') AT TIME ZONE 'Europe/Moscow' END
    UNION ALL
    SELECT b.user_id,b.chat_id,'staff-day:'||local_day,'today',
           'Защиты на сегодня · '||count(*)||'. Первая в '||to_char(min(se.starts_at) AT TIME ZONE 'Europe/Moscow','HH24:MI')||' МСК.'
    FROM bindings b CROSS JOIN (SELECT (now() AT TIME ZONE 'Europe/Moscow')::date local_day) d
    JOIN sessions se ON (se.starts_at AT TIME ZONE 'Europe/Moscow')::date=d.local_day
    JOIN groups g ON g.id=se.group_id
    WHERE (b.role='admin' OR b.role='teacher' AND g.teacher_id=b.user_id)
    GROUP BY b.user_id,b.chat_id,local_day
    HAVING now()>=least((local_day+time '09:00') AT TIME ZONE 'Europe/Moscow',
        CASE WHEN (min(se.starts_at) AT TIME ZONE 'Europe/Moscow')::time<time '09:00' THEN min(se.starts_at)-interval '1 hour' END)
        AND now()<max(se.ends_at)
    UNION ALL
    SELECT b.user_id,b.chat_id,'staff-queue:'||sl.id||':'||sl.booked_for,'queue',
        'Очередь · '||se.title||' · запись №'||(sl.position+1)||' · '||to_char(sl.starts_at AT TIME ZONE 'Europe/Moscow','HH24:MI')||' МСК'
    FROM bindings b JOIN groups g ON g.teacher_id=b.user_id JOIN sessions se ON se.group_id=g.id
    CROSS JOIN LATERAL (SELECT * FROM slots WHERE session_id=se.id AND status='booked' ORDER BY position LIMIT 1) sl
    WHERE b.role IN ('teacher','admin') AND now() BETWEEN se.starts_at AND se.ends_at AND sl.starts_at<=now()
    UNION ALL
    SELECT b.user_id,b.chat_id,'summary:'||se.id,'summary',
        'Завершена защита · '||se.title||'. Сдали: '||count(*) FILTER(WHERE sl.status='passed')||
        ', на доработку: '||count(*) FILTER(WHERE sl.status='revision')||', пропусков: '||count(*) FILTER(WHERE sl.status='skipped')
    FROM bindings b JOIN groups g ON g.teacher_id=b.user_id JOIN sessions se ON se.group_id=g.id
    LEFT JOIN slots sl ON sl.session_id=se.id
    WHERE b.role IN ('teacher','admin') AND se.ends_at BETWEEN greatest(b.linked_at,now()-interval '1 day') AND now()
    GROUP BY b.user_id,b.chat_id,se.id
    UNION ALL
    SELECT b.user_id,b.chat_id,'admin-day:'||(now() AT TIME ZONE 'Europe/Moscow')::date,'requests',
        'Заявок на вступление ожидают решения: '||(SELECT count(*) FROM memberships WHERE status='pending')
    FROM bindings b WHERE b.role='admin' AND (now() AT TIME ZONE 'Europe/Moscow')::time>=time '09:00'
)
SELECT c.* FROM candidates c JOIN bindings b USING(user_id,chat_id)
WHERE NOT(c.kind=ANY(b.muted)) AND NOT EXISTS(SELECT 1 FROM telegram_sent s WHERE s.user_id=c.user_id AND s.item_key=c.key)
ORDER BY (kind IN ('queue','offer')) DESC,c.user_id,c.key LIMIT 100
