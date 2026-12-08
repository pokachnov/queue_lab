"""Validate the token without writing it to the terminal or logs."""
import sys
from pathlib import Path
from bot import telegram

if __name__ == "__main__":
    try:
        account = telegram(Path(sys.argv[1]).read_text().strip(), "getMe")
        if account.get("username", "").lower() != "queue_lab_hse_bot":
            sys.exit("Токен принадлежит другому боту.")
    except Exception:
        sys.exit("Не удалось проверить токен через Telegram. Проверьте токен и доступ сервера к api.telegram.org.")
