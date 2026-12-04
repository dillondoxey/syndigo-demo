"""Offline daily-delivery tests. All SMTP traffic is mocked."""
import importlib.util
import os
import json
import subprocess
import sys
from email import policy
from email.parser import BytesParser
import tempfile
import unittest
import uuid
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

path = Path(__file__).resolve().parents[2] / "skill/syndigo-product-enrichment/scripts/feedback.py"
spec = importlib.util.spec_from_file_location("skill_feedback", path)
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


class Delivery(unittest.TestCase):
    def test_uncertain_delivery_keeps_its_original_id_after_recipient_change(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(worker, "ROOT", Path(folder)), patch.dict(os.environ, {
            "SYNDIGO_FEEDBACK_SMTP_HOST": "example.invalid", "SYNDIGO_FEEDBACK_FROM": "sender@example.invalid"
        }), patch.object(worker.smtplib, "SMTP_SSL") as relay:
            db = worker.connection()
            try:
                with db:
                    db.execute("INSERT INTO settings VALUES('recipient','owner@example.invalid')")
                at = datetime(2026, 12, 3, 14, tzinfo=worker.ZONE)
                item = dict.fromkeys(worker.FIELDS, "Example")
                item.update(feedbackId=str(uuid.uuid4()), gtin="00814743016934", category="Image")
                worker.record(db, item, at)
                smtp = relay.return_value.__enter__.return_value
                smtp.send_message.side_effect = worker.smtplib.SMTPServerDisconnected()
                first = worker.deliver_due(db, at.replace(hour=18))
                day, original = db.execute("SELECT day,message_id FROM delivery").fetchone()
                self.assertEqual(first["needsRelayCheck"], [{"day": day, "messageId": original}])
                with db:
                    db.execute("UPDATE settings SET value='new-owner@example.invalid' WHERE key='recipient'")
                del os.environ["SYNDIGO_FEEDBACK_SMTP_HOST"]
                again = worker.deliver_due(db, at.replace(day=4))
                self.assertEqual(first, again)
                self.assertEqual(1, relay.call_count)
                self.assertEqual(1, smtp.send_message.call_count)
            finally:
                db.close()

    def test_a_refused_window_does_not_block_a_later_window(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(worker, "ROOT", Path(folder)), patch.dict(os.environ, {
            "SYNDIGO_FEEDBACK_SMTP_HOST": "example.invalid", "SYNDIGO_FEEDBACK_FROM": "sender@example.invalid"
        }), patch.object(worker.smtplib, "SMTP_SSL") as relay:
            db = worker.connection()
            try:
                with db:
                    db.execute("INSERT INTO settings VALUES('recipient','owner@example.invalid')")
                at = datetime(2026, 12, 3, 14, tzinfo=worker.ZONE)
                for day in (3, 4):
                    item = dict.fromkeys(worker.FIELDS, "Example")
                    item.update(feedbackId=str(uuid.uuid4()), gtin="00814743016934", category="Image")
                    worker.record(db, item, at.replace(day=day))
                smtp = relay.return_value.__enter__.return_value
                smtp.send_message.side_effect = [worker.smtplib.SMTPDataError(552, "Message rejected"), {}, {}]
                first = worker.deliver_due(db, at.replace(day=5))
                self.assertEqual(first["sentDays"], ["2026-12-04"])
                self.assertEqual(first["refusedDays"], [{"day": "2026-12-03", "reason": "SMTPDataError"}])
                self.assertEqual(worker.deliver_due(db, at.replace(day=5))["sentDays"], ["2026-12-03"])
                self.assertEqual(3, smtp.send_message.call_count)
            finally:
                db.close()

    def test_existing_manual_correction_and_new_denial_share_a_digest(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(worker, "ROOT", Path(folder)):
            db = worker.connection()
            try:
                now = datetime(2026, 12, 3, 10, tzinfo=worker.ZONE)
                day = worker.digest_day(now)
                old = {"gtin": "00814743016934", "product": "WindBots", "recipient": "Marketplace Partner",
                       "attribute": "Package Depth", "locale": "", "proposal": "12 in", "problem": "Wrong unit",
                       "correction": "I used inches.", "category": "Package or units", "suggestedRule": "Check units."}
                key = str(uuid.uuid4())
                with db:
                    db.execute("INSERT INTO feedback VALUES(?,?,?,?)", (key, day, now.isoformat(), json.dumps(old)))
                retry = worker.record(db, dict(old, feedbackId=key), now)
                self.assertTrue(retry["alreadyRecorded"])
                self.assertNotIn("source", retry)
                denial = dict(old, feedbackType="denial", feedbackId=str(uuid.uuid4()),
                              correction="I'll consult our receiving team.", source="Receiving log")
                worker.record(db, denial, now)
                report = worker.digest(db, day)
                self.assertIn("1 correction, 1 denial", report["subject"])
                self.assertIn("Employee correction: I used inches.", report["body"])
                self.assertIn("Employee alternative or next action: I'll consult our receiving team.", report["body"])
                self.assertIn("Employee source: Receiving log", report["body"])
                self.assertEqual(1, report["body"].count("Employee source:"))
                self.assertEqual(json.dumps(old), db.execute("SELECT data FROM feedback WHERE id=?", (key,)).fetchone()[0])
            finally:
                db.close()

    def test_exported_preview_opens_as_an_email(self):
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / "sample.eml"
            output = subprocess.check_output([sys.executable, str(path), "preview", "--eml", str(target)],
                env={**os.environ, "SYNDIGO_FEEDBACK_DIR": folder})
            self.assertEqual("preview", json.loads(output)["status"])
            message = BytesParser(policy=policy.default).parsebytes(target.read_bytes())
            self.assertTrue(str(message["Subject"]).startswith("[Preview]"))
            self.assertFalse((Path(folder) / "feedback.sqlite").exists())

    def test_cutoff_catchup_and_repeat(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(worker, "ROOT", Path(folder)), patch.dict(os.environ, {
            "SYNDIGO_FEEDBACK_SMTP_HOST": "example.invalid", "SYNDIGO_FEEDBACK_FROM": "sender@example.invalid"
        }), patch.object(worker.smtplib, "SMTP_SSL") as relay:
            db = worker.connection()
            try:
                with db:
                    db.execute("INSERT INTO settings VALUES('recipient','owner@example.invalid')")
                before = datetime(2026, 12, 3, 16, 59, tzinfo=worker.ZONE)
                after = before.replace(hour=17, minute=0)
                args = {k: "Example" for k in worker.FIELDS}
                args.update(feedbackId=str(uuid.uuid4()), category="Image", gtin="00814743016934")
                worker.record(db, args, before)
                worker.record(db, dict(args, feedbackId=str(uuid.uuid4())), after)
                self.assertEqual([], worker.deliver_due(db, before)["sentDays"])
                self.assertEqual(["2026-12-03"], worker.deliver_due(db, after)["sentDays"])
                self.assertEqual([], worker.deliver_due(db, after)["sentDays"])
                self.assertEqual(["2026-12-04"], worker.deliver_due(db, after.replace(day=6))["sentDays"])
                smtp = relay.return_value.__enter__.return_value
                self.assertEqual(2, smtp.send_message.call_count)
                message = smtp.send_message.call_args.args[0]
                self.assertEqual("owner@example.invalid", message["To"])
                self.assertIn("Proposed skill edit", message.get_content())
            finally: db.close()


if __name__ == "__main__":
    unittest.main()
