#!/usr/bin/env python3
"""Read-only checks from the presenter's Mac to the designated LAN guest."""
import errno
import ipaddress
import json
import socket
import sys
from urllib.error import HTTPError
from urllib.request import urlopen

if len(sys.argv) != 2:
    raise SystemExit('Usage: python3 mock-syndigo/deploy/lan-smoke.py GUEST_IPV4')
ip = ipaddress.IPv4Address(sys.argv[1])
origin = f'http://{ip}:4010'
with urlopen(origin, timeout=5) as res:
    assert res.status == 200 and 'Level Up Games' in res.read().decode('utf-8')
with urlopen(origin + '/healthz', timeout=5) as res:
    assert json.load(res)['ok'] is True
with urlopen(origin + '/mock/products?take=1', timeout=5) as res:
    products = json.load(res)
    assert products['TotalCount'] == 24 and len(products['Products']) >= 1
for path in ['/seed/ground_truth.json', '/ground_truth.json']:
    try:
        urlopen(origin + path, timeout=5).close()
    except HTTPError as error:
        assert error.code == 404
    else:
        raise SystemExit('Unexpected readable private fixture path.')
try:
    with socket.create_connection((str(ip), 8080), timeout=3):
        raise SystemExit('MCP port reachable over the LAN.')
except OSError as error:
    if error.errno not in (errno.ECONNREFUSED, errno.ETIMEDOUT) and not isinstance(error, TimeoutError):
        raise
print(f'LAN UI and API healthy at {origin}; 24 products; private fixture paths return 404; MCP port closed on LAN.')
