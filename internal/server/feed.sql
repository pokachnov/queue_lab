WITH booked AS (
    SELECT sl.*, se.title, se.starts_at AS session_start, se.ends_at AS session_end,
           CASE WHEN se.stream_capacity IS NULL THEN row_number() OVER (PARTITION BY sl.session_id ORDER BY sl.position)
                WHEN sl.ends_at>now() THEN 1 END AS place
    FROM memberships m JOIN sessions se ON se.group_id=m.group_id
    JOIN slots sl ON sl.session_id=se.id AND sl.status='booked'
    WHERE m.student_id=$1 AND m.status='active' AND se.ends_at>now() AND $2='student'
), mine AS (
    SELECT *, id::text || ':' || booked_for::text AS booking,
        to_char(starts_at AT TIME ZONE 'Europe/Moscow','HH24:MI') AS clock
    FROM booked WHERE student_id=$1
), feed(key,kind,message,destination,at) AS (
    SELECT 'event:'||e.id,e.kind,e.message,
        CASE WHEN e.kind='decision' THEN 'groups' WHEN e.kind IN ('revision','result') AND se.ends_at<=now() THEN 'archive' ELSE 'schedule' END,e.created_at
    FROM notification_events e LEFT JOIN sessions se ON se.id=e.session_id
    WHERE e.user_id=$1 AND $2='student' AND e.created_at>now()-interval '30 days'
      AND (e.kind='decision' OR EXISTS(SELECT 1 FROM memberships m WHERE m.group_id=e.group_id AND m.student_id=$1 AND m.status='active'))
      AND (e.kind<>'published' OR se.ends_at>now())
    UNION ALL
    SELECT 'today:'||booking,'today','Сегодня защита · '||title||' · '||clock||' МСК','schedule',session_start
    FROM mine WHERE session_start>now() AND (session_start AT TIME ZONE 'Europe/Moscow')::date=(now() AT TIME ZONE 'Europe/Moscow')::date
    UNION ALL
    SELECT 'queue:'||place||':'||booking,'queue',
      CASE place WHEN 1 THEN 'Ваша очередь · ' ELSE 'Перед вами один человек · ' END || title || ' · ' || clock || ' МСК','schedule',session_start
    FROM mine WHERE session_start<=now() AND (place=2 OR (place=1 AND starts_at<=now()))
    UNION ALL
    SELECT 'shift:'||booking||':'||starts_at::text,'shift','Перенос · '||title||' · '||
      to_char(booked_for AT TIME ZONE 'Europe/Moscow','HH24:MI')||' → '||clock||' МСК','schedule',session_start
    FROM mine WHERE abs(extract(epoch FROM starts_at-booked_for))>=300
    UNION ALL
    SELECT 'offer:'||o.slot_id||':'||w.ticket,'offer','Вам предложено место · '||se.title||' · '||
      to_char(b.book_at AT TIME ZONE 'Europe/Moscow','HH24:MI')||' МСК','schedule',se.starts_at
    FROM slot_offers o JOIN bookable_slots b ON b.id=o.slot_id JOIN sessions se ON se.id=b.session_id
    JOIN session_waiters w ON w.session_id=se.id AND w.student_id=o.student_id
    WHERE o.student_id=$1 AND $2='student'
    UNION ALL
    SELECT 'requests:'||g.id||':'||max(m.created_at)::text||':'||count(*),'requests',
      'Заявки в группу '||g.name||' · '||count(*),'requests',max(m.created_at)
    FROM memberships m JOIN groups g ON g.id=m.group_id
    WHERE m.status='pending' AND ($2='admin' OR ($2='teacher' AND g.teacher_id=$1))
    GROUP BY g.id
)