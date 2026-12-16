"""QueueLab Telegram worker. Runs under the app, using Python 3 and psql."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit, urlunsplit, unquote, parse_qsl, urlencode

ROOT = Path(__file__).resolve().parent
KINDS = {"today": "План дня", "published": "Новая запись", "queue": "Очередь",
         "offer": "Лист ожидания", "shift": "Перенос", "revision": "Доработка",
         "result": "Итог ученика", "decision": "Решение по заявке",
         "requests": "Заявки", "summary": "Итог защиты"}
HELP = ("Подключение: QueueLab → Настройки → Telegram.\n"
        "/settings — виды уведомлений\n/mute queue — выключить очередь\n"
        "/unmute queue — включить очередь\n/stop — отвязать аккаунт")


def query(sql, **params):
    # psql quotes :'variable' as a SQL literal. Credentials stay in the environment.
    args = ["psql", "-XqAt", "-v", "ON_ERROR_STOP=1"]
    for key, value in params.items():
        args.extend(["-v", f"{key}={value}"])
    db = urlsplit(os.environ["DATABASE_URL"])
    env = dict(os.environ, PGCLIENTENCODING="UTF8")
    if db.password is not None:
        env["PGPASSWORD"] = unquote(db.password)
    options = dict(parse_qsl(db.query))
    if "password" in options:
        env["PGPASSWORD"] = options.pop("password")
    host = db.netloc.rsplit("@", 1)[-1]
    if db.username:
        host = db.username + "@" + host
    args.extend(["-d", urlunsplit((db.scheme, host, db.path, urlencode(options), ""))])
    result = subprocess.run(args, input=sql, text=True, encoding="utf8", env=env,
                            capture_output=True, timeout=30, check=True)
    return result.stdout.strip()


def delivery_sql():
    feed = (ROOT.parent / "internal" / "server" / "feed.sql" if (ROOT.parent / "internal" / "server" / "feed.sql").exists() else ROOT / "feed.sql").read_text(encoding="utf8").strip()
    return (ROOT / "delivery.sql").read_text(encoding="utf8").strip().replace(
        "/* PERSONAL_FEED */", feed.replace("$1", "recipient.user_id").replace("$2", "recipient.role"))


def telegram_client():
    # The token validator and polling worker must use the same route.
    config = ROOT.parent / ".telegram-proxy"
    proxy = os.getenv("TELEGRAM_PROXY_URL") or (
        config.read_text(encoding="utf8").strip() if config.is_file() else ""
    )
    if not proxy:
        return urllib.request.build_opener()
    return urllib.request.build_opener(urllib.request.ProxyHandler({"https": proxy}))


def telegram(token, method, **data):
    req = urllib.request.Request(f"https://api.telegram.org/bot{token}/{method}",
                                 data=json.dumps(data).encode(),
                                 headers={"Content-Type": "application/json"})
    with telegram_client().open(req, timeout=30) as res:
        return json.load(res)["result"]


def command(chat, text):
    cmd, _, arg = text.strip().partition(" ")
    if cmd == "/start" and arg:
        digest = hashlib.sha256(arg.encode()).hexdigest()
        result = query("""WITH code AS (
            DELETE FROM telegram_codes WHERE digest=decode(:'digest','hex') AND expires_at>now()
              AND NOT EXISTS (SELECT 1 FROM telegram_links WHERE chat_id=:'chat' AND user_id<>telegram_codes.user_id)
            RETURNING user_id)
            INSERT INTO telegram_links(user_id,chat_id) SELECT user_id,:'chat' FROM code
            ON CONFLICT(user_id) DO UPDATE SET chat_id=excluded.chat_id,linked_at=now()
            RETURNING 'ok';""", digest=digest, chat=chat)
        return "QueueLab подключён. /settings — настройки." if result else "Ссылка истекла или чат уже привязан. Проверьте настройки QueueLab."
    if cmd == "/stop":
        query("""WITH removed AS (DELETE FROM telegram_links WHERE chat_id=:'chat' RETURNING user_id)
                 DELETE FROM telegram_codes WHERE user_id IN (SELECT user_id FROM removed);""", chat=chat)
        return "Рассылка отключена."
    if cmd in ("/mute", "/unmute") and arg in KINDS:
        expr = "array_append(array_remove(muted,:'kind'),:'kind')" if cmd == "/mute" else "array_remove(muted,:'kind')"
        result = query(f"UPDATE telegram_links SET muted={expr} WHERE chat_id=:'chat' RETURNING 'ok';", chat=chat, kind=arg)
        return "Настройки сохранены." if result else HELP
    if cmd == "/settings":
        raw = query("SELECT to_json(muted) FROM telegram_links WHERE chat_id=:'chat';", chat=chat)
        if raw:
            muted = json.loads(raw)
            return "\n".join(f"{label}: {'выкл' if key in muted else 'вкл'} · {key}"
                             for key, label in KINDS.items()) + "\n/mute код или /unmute код"
    return HELP


def dispatch(token, sql):
    raw = query("SELECT coalesce(json_agg(q),'[]') FROM (" + sql + ") q;")
    for item in json.loads(raw):
        chat = item["chat_id"]
        # Roles, queue position or the linked chat can change while a batch is sent.
        current_sql = sql.replace("FROM telegram_links l JOIN users u ON u.id=l.user_id",
                                  "FROM telegram_links l JOIN users u ON u.id=l.user_id WHERE l.user_id=:'uid' AND l.chat_id=:'chat'")
        message = query("SELECT message FROM (" + current_sql + ") q WHERE key=:'key';",
                        uid=item["user_id"], chat=chat, key=item["key"])
        if not message:
            continue
        try:
            telegram(token, "sendMessage", chat_id=chat, text=message[:4000])
        except urllib.error.HTTPError as error:
            if error.code != 403:
                raise
            query("DELETE FROM telegram_links WHERE chat_id=:'chat' AND user_id=:'uid';",
                  chat=chat, uid=item["user_id"])
            continue
        query("""INSERT INTO telegram_sent(user_id,item_key)
                 SELECT user_id,:'key' FROM telegram_links WHERE user_id=:'uid' AND chat_id=:'chat'
                 ON CONFLICT DO NOTHING;""", uid=item["user_id"], chat=chat, key=item["key"])
        time.sleep(0.1)


def main():
    import fcntl
    lock = open(".telegram-worker.lock", "a")
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    parent = os.getppid()
    token = os.environ.get("TELEGRAM_BOT_TOKEN") or Path(".telegram-token").read_text().strip()
    if telegram(token, "getMe")["username"].lower() != "queue_lab_hse_bot":
        raise ValueError("unexpected bot")
    sql = delivery_sql()
    offset = 0
    while os.getppid() == parent:
        if not os.environ.get("TELEGRAM_BOT_TOKEN") and Path(".telegram-token").read_text().strip() != token:
            return
        try:
            updates = telegram(token, "getUpdates", offset=offset, timeout=5, allowed_updates=["message"])
            if os.getppid() != parent:
                break
            for update in updates:
                message = update.get("message", {})
                chat = message.get("chat", {})
                if chat.get("type") == "private" and "text" in message:
                    answer = command(chat["id"], message["text"])
                    try:
                        telegram(token, "sendMessage", chat_id=chat["id"], text=answer)
                    except urllib.error.HTTPError as error:
                        if error.code != 403:
                            raise
                offset = update["update_id"] + 1
            dispatch(token, sql)
        except Exception as error:
            # Exceptions may contain a bot URL, command arguments or a database URL.
            print("telegram cycle failed:", type(error).__name__, file=sys.stderr, flush=True)
            time.sleep(5)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print("telegram startup failed:", type(error).__name__, file=sys.stderr)
        sys.exit(1)
