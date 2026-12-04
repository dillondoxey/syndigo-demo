# Private demo container

The intended guest is an unprivileged Debian 12 or Ubuntu 24.04 LXC named `syndigo-demo` on `proxmox.example.invalid`. Its UI uses LAN port 4010. The MCP service listens on `127.0.0.1:8080` inside the guest. The mock keeps its catalog in memory and reloads the seed after a service restart.

## Check access from the Mac

```sh
python3 mock-syndigo/deploy/pve_api.py
```

This read-only check uses the login in the ignored local `.env`. It prints the next available CTID and eligible host storage on success. It pins the private Proxmox TLS certificate observed on the presenter LAN on December 3, 2026. If a replacement certificate is installed, verify its SHA-256 fingerprint with the host administrator before updating the pin.

## Create the guest

1. Sign in to the PVE node with the authorized account. Select **Create CT** and use the next free CTID. Check for an existing guest named `syndigo-demo` before creating the new guest. Record the allocated CTID.
2. Set the hostname to `syndigo-demo`, select **Unprivileged container** and **Start at boot**, and include a presenter-controlled SSH public key for guest administration. Keep its private key on the Mac. A new dedicated key can be created with `ssh-keygen -t ed25519 -f ~/.ssh/syndigo-demo`.
3. Select the Debian 12 or Ubuntu 24.04 standard template on the node's container-template storage. If necessary, download that template using the storage's **CT Templates** view.
4. Set 2 vCPUs, 2048 MiB RAM, 512 MiB swap and a 16 GiB root disk on the default container storage. Attach eth0 to vmbr0 with IPv4 DHCP. Use the guest network settings supplied by your host administrator for static addressing.
5. Start the new guest. Use **Summary** or the guest console command `ip -4 addr show dev eth0` to obtain its LAN address. Confirm the guest's SSH host fingerprint at the console with `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` before accepting its SSH host key on the Mac.

## Install and verify

Run these commands from the project root on the Mac with the new guest address in `guest_ip`. The first two commands install build dependencies locally. The archive contains runtime packages, compiled application modules, the UI, 11 runtime seed files, the Python workbook reader, the enrichment skill’s feedback worker and the guest setup tools. An authorized catalog run uses live public UPC searches and a checksum-verified supplier workbook for supported packaging gaps. Its coverage reports attempted and completed reads. Set `SYNDIGO_CATALOG_RESEARCH_MODE=offline` in the mock service environment for a snapshot-only run. The service account is `demo`. The guest generates and retains the two services' credentials and the MCP path secret in root-owned, mode-600 environment files.

```sh
npm --prefix mock-syndigo ci
npm --prefix syndigo-mcp ci
bundle_dir=$(mktemp -d)
python3 mock-syndigo/deploy/bundle.py "$bundle_dir/runtime.tar.gz"
ssh -i ~/.ssh/syndigo-demo "root@$guest_ip" 'install -d -m 755 /opt/syndigo-demo && tar xzf - -C /opt/syndigo-demo' < "$bundle_dir/runtime.tar.gz"
ssh -i ~/.ssh/syndigo-demo "root@$guest_ip" 'bash /opt/syndigo-demo/deploy/guest-install.sh && syndigo-demo-verify'
```

Use the Proxmox **Reboot** control on the new container. Compare the guest boot IDs before and after using the command below. After reboot, check the automatic service startup and the LAN route. If the guest's DHCP address changes, read the new address from Proxmox and update `guest_ip`. The guest prepares its current LAN asset and reviewer URLs at boot.

```sh
ssh -i ~/.ssh/syndigo-demo "root@$guest_ip" 'cat /proc/sys/kernel/random/boot_id'
ssh -i ~/.ssh/syndigo-demo "root@$guest_ip" 'syndigo-demo-verify'
python3 mock-syndigo/deploy/lan-smoke.py "$guest_ip"
```

## Operate the MCP service

The write control restarts only the MCP process. Its connections can reconnect after the restart. Both commands preserve the path secret.

```sh
ssh -i ~/.ssh/syndigo-demo "root@$guest_ip" 'syndigo-demo-env writes off'
ssh -i ~/.ssh/syndigo-demo "root@$guest_ip" 'syndigo-demo-env writes on'
```

To copy just the connector path secret to the presenter's clipboard, run the following on the Mac. The pipeline directs the value to the clipboard without displaying it in the shell. For the URL, append that value to the approved public origin followed by `/mcp/` once a tunnel exists.

```sh
ssh -i ~/.ssh/syndigo-demo "root@$guest_ip" "sed -n 's/^MCP_PATH_SECRET=//p' /etc/syndigo-demo/mcp.env | tr -d '\n'" | pbcopy
```
