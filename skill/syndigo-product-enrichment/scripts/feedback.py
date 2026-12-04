"""Interactive enrichment feedback and daily email. Uses only the Python standard library."""
import argparse
import hashlib
import json
import os
import re
import smtplib
import sqlite3
import ssl
import sys
import uuid
from collections import Counter
from datetime import date, datetime, timedelta
from email.message import EmailMessage
from email.utils import format_datetime
from pathlib import Path
from zoneinfo import ZoneInfo

ZONE = ZoneInfo("America/Detroit")
CLOSE_HOUR = 17
CATEGORIES = ("Product or variant", "Package or units", "Source or freshness", "Image", "Copy or recipient rule", "Other")
FIELDS = ("gtin", "product", "recipient", "attribute", "locale", "proposal", "problem", "correction", "category", "suggestedRule")
ROOT = Path(os.environ.get("SYNDIGO_FEEDBACK_DIR", Path.home() / "Library/Application Support/SyndigoDemo/feedback"))


def digest_day(now):
    local = now.astimezone(ZONE)
    return (local.date() + timedelta(days=int(local.hour >= CLOSE_HOUR))).isoformat()


def mailbox(value):
    if not value or not re.fullmatch(r"[^\s,@;<>]+@[^\s,@;<>]+\.[^\s,@;<>]+", value):
        raise ValueError("A single email address is required.")
    return value


def connection(preview=False):
    database = ROOT / "feedback.sqlite"
    if preview and database.exists():
        return sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True, timeout=15)
    if not preview:
        ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    db = sqlite3.connect(":memory:" if preview else database, timeout=15)
    db.executescript("""
        CREATE TABLE IF NOT EXISTS feedback (
            id TEXT PRIMARY KEY, day TEXT NOT NULL, submitted TEXT NOT NULL, data TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS by_day ON feedback(day);
        CREATE TABLE IF NOT EXISTS delivery (
            day TEXT PRIMARY KEY, state TEXT NOT NULL, message_id TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    """)
    return db


def record(db, item, now):
    key = str(uuid.UUID(item["feedbackId"]))
    data = {}
    feedback_type = item.get("feedbackType", "manualCorrection")
    if feedback_type not in ("denial", "manualCorrection"):
        raise ValueError("Expected denial or manualCorrection for feedbackType.")
    fields = FIELDS
    if feedback_type == "denial" or "source" in item:
        fields += ("source",)
    for field in fields:
        value = item.get(field)
        if not isinstance(value, str) or (not value.strip() and field != "locale") or len(value) > 2500:
            raise ValueError(f"Expected a short text value for {field}.")
        data[field] = value.strip()
    if feedback_type == "denial":
        data["feedbackType"] = feedback_type
    if not re.fullmatch(r"\d{8,14}", data["gtin"]) or data["category"] not in CATEGORIES:
        raise ValueError("Invalid GTIN or issue category.")
    payload = json.dumps(data, ensure_ascii=False)
    receipt = {"feedbackId": key, "feedbackType": feedback_type, "problem": data["problem"],
               "correction": data["correction"]}
    if "source" in data:
        receipt["source"] = data["source"]
    with db:
        # Lock before assigning the business day so a closing digest cannot race this intake.
        db.execute("BEGIN IMMEDIATE")
        current = now or datetime.now(ZONE)
        day = digest_day(current)
        existing = db.execute("SELECT day,data FROM feedback WHERE id=?", (key,)).fetchone()
        if existing:
            if json.loads(existing[1]) != data:
                raise ValueError("This feedback ID already refers to a different correction or denial.")
            return {**receipt, "digestDay": existing[0], "alreadyRecorded": True}
        db.execute("INSERT INTO feedback VALUES(?,?,?,?)", (key, day, current.isoformat(), payload))
    return {**receipt, "digestDay": day, "alreadyRecorded": False}


def address(db):
    setting = db.execute("SELECT value FROM settings WHERE key='recipient'").fetchone()
    return mailbox(setting[0]) if setting else None


def digest(db, day):
    date.fromisoformat(day)
    records = db.execute("SELECT id,data FROM feedback WHERE day=? ORDER BY submitted,id", (day,)).fetchall()
    items = [(key, json.loads(payload)) for key, payload in records]
    denials = sum(data.get("feedbackType") == "denial" for _, data in items)
    corrections = len(items) - denials
    summary = []
    if corrections or not items:
        summary.append(f"{corrections} correction{'s' if corrections != 1 else ''}")
    if denials:
        summary.append(f"{denials} denial{'s' if denials != 1 else ''}")
    subject = f"Syndigo enrichment feedback | {day} | {', '.join(summary)}"
    lines = [f"Employee feedback for the intake window ending {day} at 5 PM Detroit time.", ""]
    if not items:
        lines.append("No employee feedback was recorded in this window.")
    counts = Counter(data["category"] for _, data in items)
    for category, count in counts.most_common():
        group = [(key, data) for key, data in items if data["category"] == category]
        lines.append(f"{category} ({count})")
        # Preserve distinct employee-backed recommendations and tie each to an example.
        rules = {}
        for key, data in group:
            rule = " ".join(data["suggestedRule"].split())
            rules.setdefault(rule, []).append((key, data))
        for rule, cases in rules.items():
            lines.append(f"Proposed skill edit ({len(cases)}): {rule}")
            for key, case in cases:
                denied = case.get("feedbackType") == "denial"
                lines.extend([f"{'Denied suggestion' if denied else 'Manual correction'}: {case['product']} · GTIN {case['gtin']} · {case['recipient']} · {case['attribute']}"
                              + (f" · {case['locale']}" if case["locale"] else ""),
                              f"Proposed value: {case['proposal']}",
                              f"Employee reason: {case['problem']}",
                              f"{'Employee alternative or next action' if denied else 'Employee correction'}: {case['correction']}"])
                if "source" in case:
                    lines.append(f"Employee source: {case['source']}")
                lines.extend([f"Feedback ID: {key}", ""])
    if items:
        lines.append("Owner decision: review the proposed wording and test it on another product before editing the skill.")
    return {"to": address(db), "subject": subject, "body": "\n".join(lines), "count": len(items), "day": day}


def email_message(report, now, sender, message_id):
    msg = EmailMessage()
    msg["Subject"] = report["subject"]
    msg["To"] = report["to"] or "demo-owner@example.invalid"
    msg["From"] = sender
    msg["Date"] = format_datetime(now)
    msg["Message-ID"] = message_id
    msg.set_content(report["body"])
    return msg


def deliver_due(db, now):
    # Every earlier window is closed; a laptop can catch up after time offline.
    # Let any intake that acquired the write lock before cutoff finish assigning its day.
    # Once this barrier passes, new arrivals belong to the current open window.
    with db:
        db.execute("BEGIN IMMEDIATE")
        due = db.execute("""SELECT DISTINCT f.day FROM feedback f LEFT JOIN delivery d ON d.day=f.day
                            WHERE f.day < ? AND COALESCE(d.state,'') != 'sent' ORDER BY f.day""",
                         (digest_day(now),)).fetchall()
    sent = []
    uncertain = []
    refused = []
    for (day,) in due:
        previous = db.execute("SELECT state,message_id FROM delivery WHERE day=?", (day,)).fetchone()
        if previous:
            if previous[0] == "sending":
                uncertain.append({"day": day, "messageId": previous[1]})
            continue
        report = digest(db, day)
        if not report["to"]:
            raise ValueError("Configure the digest recipient first.")
        host = os.environ.get("SYNDIGO_FEEDBACK_SMTP_HOST")
        if not host:
            raise ValueError("Configure SYNDIGO_FEEDBACK_SMTP_HOST before sending.")
        sender = mailbox(os.environ.get("SYNDIGO_FEEDBACK_FROM"))
        token = hashlib.sha256((report["to"] + day).encode()).hexdigest()[:32]
        msg_id = f"<syndigo-{token}@{sender.split('@')[1]}>"
        msg = email_message(report, now, sender, msg_id)
        with smtplib.SMTP_SSL(host, int(os.environ.get("SYNDIGO_FEEDBACK_SMTP_PORT", "465")),
                              timeout=30, context=ssl.create_default_context()) as smtp:
            if os.environ.get("SYNDIGO_FEEDBACK_SMTP_USER"):
                smtp.login(os.environ["SYNDIGO_FEEDBACK_SMTP_USER"], os.environ["SYNDIGO_FEEDBACK_SMTP_PASSWORD"])
            with db:
                claimed = db.execute("INSERT OR IGNORE INTO delivery VALUES(?,?,?)", (day, "sending", msg_id)).rowcount
            if not claimed:
                previous = db.execute("SELECT state,message_id FROM delivery WHERE day=?", (day,)).fetchone()
                if previous and previous[0] == "sending":
                    uncertain.append({"day": day, "messageId": previous[1]})
                continue
            try:
                smtp.send_message(msg)
            except (smtplib.SMTPRecipientsRefused, smtplib.SMTPSenderRefused, smtplib.SMTPDataError) as exc:
                # Explicit refusal means the server did not accept this message.
                with db:
                    db.execute("DELETE FROM delivery WHERE day=?", (day,))
                refused.append({"day": day, "reason": type(exc).__name__})
                continue
            except (smtplib.SMTPException, OSError):
                uncertain.append({"day": day, "messageId": msg_id})
                continue
            with db:
                db.execute("UPDATE delivery SET state='sent' WHERE day=?", (day,))
            sent.append(day)
    return {"sentDays": sent, "needsRelayCheck": uncertain, "refusedDays": refused}


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    cmds = parser.add_subparsers(dest="action", required=True)
    cmds.add_parser("record")
    preview = cmds.add_parser("preview")
    preview.add_argument("--day", type=date.fromisoformat)
    preview.add_argument("--eml", type=Path)
    cmds.add_parser("deliver-due")
    reconcile = cmds.add_parser("reconcile", help="Use only after checking an uncertain Message-ID with the relay.")
    reconcile.add_argument("--day", required=True, type=date.fromisoformat)
    reconcile.add_argument("--message-id", required=True)
    reconcile.add_argument("--relay-result", required=True, choices=("accepted", "not-accepted"))
    cmds.add_parser("configure").add_argument("--to", required=True)
    args = parser.parse_args()
    now = datetime.now(ZONE)
    db = connection(preview=args.action == "preview")
    try:
        if args.action == "record":
            result = record(db, json.load(sys.stdin), None)
        elif args.action == "configure":
            with db:
                db.execute("INSERT OR REPLACE INTO settings VALUES('recipient',?)", (mailbox(args.to),))
            result = {"recipient": address(db)}
        elif args.action == "reconcile":
            with db:
                operation = ("UPDATE delivery SET state='sent'" if args.relay_result == "accepted" else "DELETE FROM delivery")
                changed = db.execute(operation + " WHERE day=? AND message_id=? AND state='sending'",
                                     (str(args.day), args.message_id)).rowcount
                if not changed:
                    raise ValueError("No uncertain delivery matches this date and Message-ID.")
            result = {"day": str(args.day), "relayResult": args.relay_result}
        elif args.action == "deliver-due":
            result = deliver_due(db, now)
        else:
            result = digest(db, str(args.day) if args.day else digest_day(now))
            result["status"] = "preview"
            if args.eml:
                msg = email_message(result, now, "preview@example.invalid", f"<{uuid.uuid4()}@example.invalid>")
                msg.replace_header("Subject", "[Preview] " + str(msg["Subject"]))
                args.eml.write_bytes(msg.as_bytes())
                result["previewFile"] = str(args.eml)
        print(json.dumps(result, ensure_ascii=False))
        if args.action == "deliver-due" and (result["refusedDays"] or result["needsRelayCheck"]):
            sys.exit(1)
    finally:
        db.close()


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, sqlite3.Error, smtplib.SMTPException) as error:
        sys.exit(str(error))
