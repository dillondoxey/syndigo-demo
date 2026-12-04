# Local deployment settings

The optional Proxmox helper reads `mock-syndigo/deploy/.env` on the operator’s machine. The file is ignored by Git and excluded from the runtime bundle. The local mock demo runs independently of this file.

For a new installation, copy `.env.example` to `.env` with permissions restricted to the operator (`install -m 600 .env.example .env` from this directory). Fill in the hostname, node, login and SHA-256 fingerprint of the independently verified TLS certificate. Use one literal `KEY=value` per line. The helper reads the values without shell expansion.

Deployment is scoped to the designated demo container. The guest’s mock API credentials and HTTP connector secret are generated separately by the guest setup.
