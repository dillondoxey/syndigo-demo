# Presenter deployment record

As of December 3, 2026, the runnable demo is on the presenter’s Mac. The optional guest and public endpoint have not been provisioned or verified for this release.

| Item | Current value or verification |
| --- | --- |
| Mac PIM and reviewer origin | `http://127.0.0.1:4010`. The local browser and Codex connector share this instance. |
| Mac MCP | Project-scoped stdio, named `syndigo_demo`. SDK acceptance also passed against an isolated local Streamable HTTP server. |
| Target guest | `syndigo-demo` on `proxmox.example.invalid`. CTID and guest IPv4 address are unassigned. |
| Guest UI URL | Pending DHCP allocation. The planned LAN origin is `http://<guest-ip>:4010`. |
| Guest services | Prepared units are `mock-syndigo.service` and `syndigo-mcp-http.service`. Installation, boot recovery and LAN reachability await the guest. |
| Public MCP URL | Unassigned. The expected form is `https://<authorized-host>/mcp/<guest-path-secret>`. Tunnel installation, public TLS and public SDK acceptance are pending. |
| ChatGPT and recording | Custom connector setup, workspace skill upload, signed-in ChatGPT verification are pending. |

## Fixture identifiers

These values came from the running mock’s configuration and product lookup. The public deployment bundle uses the same runtime seeds.

| Presenter lookup | Value |
| --- | --- |
| Company / source party | `f0864386-7b4e-5853-9f5f-cb5966edbeb4` |
| Import vocabulary | `ad75eb4d-b458-5e66-85cd-857d48099eb0` |
| WindBots UPC | `814743016934` |
| WindBots GTIN-14 | `00814743016934` |
| WindBots product GUID | `1d3cdcdb-db7b-51f9-93ed-0346a0ff120a` |
| Marketplace Partner recipient | `6ec2f769-4647-5910-8f90-d0bd297526a4` |
| Marketplace Partner requirement set | `56f7ee6a-e40b-5062-b3a9-15746ad99973` |
| Level Up Online Store recipient | `45a4bb46-b7e7-585e-b582-a68c9d15f4fb` |
| Level Up Online Store requirement set | `6951aae6-3258-5472-8981-c654fb1aabe8` |
| Mario Kart World GTIN-14 | `00045496905453` |
| Pokémon Pokopia GTIN-14 | `00045496906047` |

## Local operations

Follow the ChatGPT desktop setup in the README. To restart a mock you started in a terminal, press **Ctrl-C** there and rerun the start command. Restarting the mock reloads the seed. In desktop Settings, restart the Syndigo MCP server to reconnect to the running mock. [Mac launch and sound check](../../skill/README.md#run-the-demo-in-chatgpt-desktop-on-this-mac)

Between recordings, use the UI’s **Reset demo** and confirm it. For the same reset from the Mac terminal, use the command below. Reset affects everyone using that instance.

```sh
curl -fsS -X POST http://127.0.0.1:4010/mock/reset
```

## Commission the guest once access is available

From the project root run `python3 mock-syndigo/deploy/pve_api.py` for a read-only access and storage check. Use the next free CTID to create the single unprivileged Debian 12 or Ubuntu 24.04 guest, with 2 vCPUs, 2 GiB RAM, 512 MiB swap, a 16 GiB root disk, DHCP on vmbr0 and start on boot. The deployment guide has the template, guest SSH key, runtime bundle, install and reboot commands. Run the LAN check from the presenter’s Mac. Record the actual CTID, IP and boot verification here after the guest passes. [Provisioning and installation commands](README.md)

With the assigned guest address in `guest_ip`, these commands operate on the new guest from the Mac. Check the boot ID both before and after a guest reboot and confirm it changes.

```sh
ssh -i ~/.ssh/syndigo-demo "root@$guest_ip" 'cat /proc/sys/kernel/random/boot_id'
ssh -i ~/.ssh/syndigo-demo "root@$guest_ip" 'syndigo-demo-verify'
python3 mock-syndigo/deploy/lan-smoke.py "$guest_ip"
open "http://$guest_ip:4010"
```

On the guest, the first restart below reconnects MCP and preserves the PIM’s in-memory session. Restart the mock when you intend to restore the seed. Both units are designed to run as `demo` and read root-owned mode-600 environment files in `/etc/syndigo-demo/`.

```sh
systemctl restart syndigo-mcp-http.service
systemctl restart mock-syndigo.service
systemctl status mock-syndigo.service syndigo-mcp-http.service --no-pager
journalctl -u mock-syndigo.service -u syndigo-mcp-http.service -n 80 --no-pager
syndigo-demo-verify
```

## Connect the public transport

After LAN verification, authorize a tunnel in the presenter’s existing account. Point its public HTTPS origin at the guest’s `http://127.0.0.1:8080`. Keep the reviewer UI and asset routes on the LAN. Install the tunnel as a guest service, record its assigned hostname and unit name, and verify public health before and after restarting that unit.

The guest installer generates the path secret. Once a tunnel exists, set `mcp_origin` to its HTTPS origin, without a trailing slash, and `guest_ip` to the actual guest IP on the presenter’s Mac. The following commands verify the guest, construct the connector URL from its installed secret and put the complete value on the Mac clipboard. Paste it into the ChatGPT connection form. The public URL grants access to demo tools and belongs in the private presenter handoff.

```sh
ssh -i ~/.ssh/syndigo-demo "root@$guest_ip" 'syndigo-demo-verify'
curl -fsS "$mcp_origin/healthz"
syndigo_path=$(ssh -i ~/.ssh/syndigo-demo "root@$guest_ip" "sed -n 's/^MCP_PATH_SECRET=//p' /etc/syndigo-demo/mcp.env")
if [ -n "$syndigo_path" ]; then
  export E2E_MCP_URL="$mcp_origin/mcp/$syndigo_path"
  printf %s "$E2E_MCP_URL" | pbcopy
fi
unset syndigo_path
```

## Run public acceptance

Public acceptance resets the catalog, creates assets and exercises publication. Allocate a disposable guest with its own MCP endpoint. On that guest, configure the reviewer and asset URLs to use the forwarded origin reachable by your test runner. Open a local SSH forward to the guest's loopback PIM (for example, local port 14010 to guest port 4010). Ordinary LAN access supports viewing. Presenter mutations require the forwarded address.

From the project root, supply the disposable guest's full HTTPS connector URL in private shell variable `E2E_MCP_URL`. Set `E2E_REVIEW_URL` to the forwarded origin and `E2E_SET_WRITES` to an absolute executable that takes `true` or `false`, sets that guest's MCP write mode and waits for service health. Export these three variables, then run:

```sh
E2E_DISPOSABLE=1 npm --prefix mock-syndigo run test:public
```

The runner reads the initial mode from the connector and restores it on exit from either phase. Catalog data is reset to fixtures. The default checkout tests use ephemeral local services regardless of these environment variables.
