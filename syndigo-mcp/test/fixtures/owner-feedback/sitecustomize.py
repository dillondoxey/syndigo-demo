"""Loaded only into the integration test's Python processes via PYTHONPATH."""
import datetime
import json
import os
import smtplib
from pathlib import Path
from unittest.mock import MagicMock


class DigestClock(datetime.datetime):
    @classmethod
    def now(cls, tz=None):
        instant = cls.fromisoformat(os.environ["TEST_DIGEST_TIME"])
        return instant.astimezone(tz) if tz else instant.astimezone().replace(tzinfo=None)


def capture(message):
    with Path(os.environ["TEST_DIGEST_OUTBOX"]).open("a", encoding="utf-8") as outbox:
        print(json.dumps({"to": str(message["To"]), "subject": str(message["Subject"]),
                          "body": message.get_content()}), file=outbox)


datetime.datetime = DigestClock
smtplib.SMTP_SSL = MagicMock()
smtplib.SMTP_SSL.return_value.__enter__.return_value.send_message.side_effect = capture
