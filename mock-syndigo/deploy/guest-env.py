#!/usr/bin/env python3
"""Maintain root-only systemd environment files in the designated container."""
import ipaddress
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
import time

if os.getuid() != 0 or socket.gethostname().split('.')[0] != 'syndigo-demo':
    raise SystemExit('Run as root in the new syndigo-demo guest.')
os.umask(0o077)
directory = Path('/etc/syndigo-demo')
directory.mkdir(mode=0o700, exist_ok=True)
mock_file = directory / 'mock.env'
mcp_file = directory / 'mcp.env'


def load(path):
    return dict(line.split('=', 1) for line in path.read_text().splitlines() if line) if path.exists() else {}


def save(path, values):
    with tempfile.NamedTemporaryFile(mode='w', dir=directory, delete=False) as temp:
        for key, value in values.items():
            temp.write(f'{key}={value}\n')
    os.replace(temp.name, path)


def address():
    for _ in range(30):
        data = json.loads(subprocess.check_output(['ip', '-j', '-4', 'addr', 'show', 'dev', 'eth0']))
        for link in data:
            for item in link['addr_info']:
                if item.get('scope') == 'global':
                    return str(ipaddress.IPv4Address(item['local']))
        time.sleep(1)
    raise SystemExit('DHCP did not assign an IPv4 address to eth0.')


mock, mcp = load(mock_file), load(mcp_file)
if sys.argv[1:] in (['writes', 'on'], ['writes', 'off']):
    if not mcp:
        raise SystemExit('Install the guest environment first.')
    mcp['SYNDIGO_ALLOW_WRITES'] = 'true' if sys.argv[2] == 'on' else 'false'
    save(mcp_file, mcp)
    subprocess.run(['systemctl', 'restart', 'syndigo-mcp-http'], check=True)
elif sys.argv[1:]:
    raise SystemExit('Usage: guest-env.py [writes on|off]')
else:
    for a, b in [('MOCK_USERNAME', 'SYNDIGO_USERNAME'), ('MOCK_SECRET', 'SYNDIGO_SECRET')]:
        if mock.get(a) and mcp.get(b) and mock[a] != mcp[b]:
            raise SystemExit('Existing service credentials disagree. Inspect the root-only files in the guest.')
        value = mock.get(a) or mcp.get(b) or secrets.token_urlsafe(32)
        mock[a] = mcp[b] = value
    origin = 'http://' + address() + ':4010'
    mock.update(MOCK_HOST='0.0.0.0', MOCK_PORT='4010')
    mcp.update(SYNDIGO_ENV='mock', SYNDIGO_BASE_URL='http://127.0.0.1:4010',
               SYNDIGO_ASSET_BASE_URL=origin + '/assets', MOCK_UI_PUBLIC_URL=origin,
               SYNDIGO_COMPANY_ID='f0864386-7b4e-5853-9f5f-cb5966edbeb4',
               SYNDIGO_VOCABULARY_ID='ad75eb4d-b458-5e66-85cd-857d48099eb0',
               MCP_HTTP_PORT='8080')
    mcp.setdefault('MCP_PATH_SECRET', secrets.token_urlsafe(48))
    mcp.setdefault('SYNDIGO_ALLOW_WRITES', 'true')
    save(mock_file, mock)
    save(mcp_file, mcp)
