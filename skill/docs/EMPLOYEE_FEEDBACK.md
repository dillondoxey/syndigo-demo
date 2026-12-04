# Employee corrections and the daily skill email

Use the interactive **Syndigo Product Enrichment** skill in local ChatGPT Work. Update the skill ZIP if you use workspace uploads. Restart the local `syndigo_demo` MCP server in desktop settings and open a new project chat. The single-Mac demo exposes `syndigo_record_skill_feedback` and `syndigo_preview_feedback_email` and uses a private journal on the connector host. For a team, configure each laptop to submit to the same feedback inbox as described below. [Skill ZIP](../syndigo-product-enrichment.zip)

## Capturing a correction

When a reviewer declines an edit, the skill asks what led to that decision. It follows up on missing details about the planned correction and its source. The feedback receipt identifies the saved entry for the owner’s daily digest.

A reviewer can also volunteer a completed manual correction, such as a feature bullet they have rewritten. With permission, the skill records their explanation and exact wording. To apply the wording in Syndigo, the reviewer separately approves a product edit. A neutral hold such as “Leave depth open until we measure it” simply leaves that field open.

## Collect feedback from personal laptops

With the default local launcher, each laptop has its own SQLite journal. To collect team feedback, point each laptop’s MCP connector at the owner’s shared intake. The employee’s feedback goes there as soon as the conversation has enough detail to record it. Only the structured entry is submitted: product and field, proposed edit, reviewer’s reason, intended action and source, draft skill change and receipt ID. The chat transcript stays outside the payload.

The shared setup needs the updated MCP connector on both ends. From a source checkout, run `npm --prefix syndigo-mcp run build` after installing dependencies. Uploading the skill alone updates the conversation instructions.

1. **On the collector host**, enable the existing demo HTTP service’s `POST /feedback` route by setting `SYNDIGO_FEEDBACK_DIR=/var/lib/syndigo-demo/feedback` and `SYNDIGO_FEEDBACK_INTAKE_TOKEN` to a new high-entropy token of at least 32 characters in the service environment. Use a token distinct from `MCP_PATH_SECRET`. On the packaged Linux guest, use the existing root-only `/etc/syndigo-demo/mcp.env` and restart `syndigo-mcp-http`. The existing HTTP service listens on loopback. Route the exact `/feedback` path from your chosen HTTPS reverse proxy or private tunnel to that listener (default port 8080). The URL below is an example.
2. **On each laptop**, set `SYNDIGO_FEEDBACK_INTAKE_URL=https://feedback.example.com/feedback` and the matching `SYNDIGO_FEEDBACK_INTAKE_TOKEN` in the local MCP server environment, then restart the connector. The token goes in the connector’s private settings, outside the skill ZIP. This changes where feedback goes while keeping the existing Syndigo product connection. The submission credential is write-only. Employees see their own receipt and the owner can preview the combined journal on the server.
3. **Check the receipt.** A successful call returns the central journal’s UUID and digest date after the write commits. If the network is down or a response is lost, the submission is unconfirmed. Retry with the same UUID and payload. An identical retry counts once. There is no automatic offline upload queue. Feedback previously recorded in single-Mac mode stays in those local journals.

## Schedule one daily email to the owner

The model proposes a skill change during the review and saves it alongside the evidence. The scheduled worker groups entries by category and matching rule text and includes the reviewer’s wording and receipt IDs. It does not run a second model or edit the skill. The owner can compare suggestions against the underlying examples before changing the skill.

On the collector host, set the shell variable `SYNDIGO_FEEDBACK_RECIPIENT` privately to the intended email address, then configure the worker once. These commands assume the existing Linux demo guest layout and service account. For another host, use the same persistent directory and OS account as your collector.

```sh
worker=/opt/syndigo-demo/skill/syndigo-product-enrichment/scripts/feedback.py
sudo -u demo env SYNDIGO_FEEDBACK_DIR=/var/lib/syndigo-demo/feedback python3 "$worker" configure --to "${SYNDIGO_FEEDBACK_RECIPIENT:?Set the owner email address}"
sudo -u demo env SYNDIGO_FEEDBACK_DIR=/var/lib/syndigo-demo/feedback python3 "$worker" preview
```

To preview a particular batch, add `--day YYYY-MM-DD` using the date on the receipt. Adding `--eml feedback-preview.eml` writes the unsent message to a file.

For delivery, put `SYNDIGO_FEEDBACK_SMTP_HOST` and `SYNDIGO_FEEDBACK_FROM` in a root-readable `/etc/syndigo-demo/feedback-mail.env` file on the collector host. Add `SYNDIGO_FEEDBACK_SMTP_USER` and `SYNDIGO_FEEDBACK_SMTP_PASSWORD` if the relay requires authentication. The worker uses implicit TLS on port 465 by default. Only the delivery service needs these credentials.

The runtime archive includes an optional Linux service and timer. When ready to enable real email, install them on the collector host:

```sh
sudo install -m 0644 /opt/syndigo-demo/deploy/syndigo-feedback-digest.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now syndigo-feedback-digest.timer
systemctl list-timers syndigo-feedback-digest.timer
```

The timer calls `feedback.py deliver-due` daily at **5:05 PM America/Detroit**. Feedback received at or after 5 PM belongs to the next day. Each nonempty closed window produces one email. Missed windows are picked up the next time the worker runs. On an ambiguous SMTP result, check the Message-ID with the relay before running `feedback.py reconcile --day YYYY-MM-DD --message-id '<message-id>' --relay-result accepted` (or `not-accepted`). This avoids automatically sending a duplicate after a connection drops.
