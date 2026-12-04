#!/bin/bash
# Read-only checks. No environment contents, authentication values or URLs with secrets are displayed.
set -euo pipefail
[[ $(id -u) == 0 && $(hostname -s) == syndigo-demo ]]
for unit in mock-syndigo syndigo-mcp-http; do
    systemctl is-enabled --quiet "$unit"
    systemctl is-active --quiet "$unit"
    pid=$(systemctl show "$unit" -p MainPID --value)
    [[ $(ps -o user= -p "$pid" | xargs) == demo ]]
    echo "$unit enabled, active, running as demo"
done
for env in /etc/syndigo-demo/{mock,mcp}.env; do
    [[ $(stat -c '%a %U' "$env") == '600 root' ]]
done
[[ $(ss -Hln4t 'sport = :4010' | awk '{print $4}') == 0.0.0.0:4010 ]]
[[ $(ss -Hlnt 'sport = :8080' | awk '{print $4}') == 127.0.0.1:8080 ]]
for port in 4010 8080; do
    curl -fsS --retry 5 --retry-connrefused "http://127.0.0.1:$port/healthz" |
        python3 -c 'import json,sys; assert json.load(sys.stdin)["ok"] is True'
done
for port_path in '4010/seed/ground_truth.json' '8080/mcp/incorrect'; do
    [[ $(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port_path") == 404 ]]
done
python3 - <<'PY'
from pathlib import Path
from urllib.parse import urlsplit
import ipaddress
import json
import subprocess
def env(name):
    return dict(line.split('=', 1) for line in Path('/etc/syndigo-demo', name+'.env').read_text().splitlines())
mock, mcp = env('mock'), env('mcp')
assert mock['MOCK_USERNAME'] == mcp['SYNDIGO_USERNAME'] and mock['MOCK_SECRET'] == mcp['SYNDIGO_SECRET']
assert len(mock['MOCK_SECRET']) >= 32 and len(mcp['MCP_PATH_SECRET']) >= 32
assert mcp['SYNDIGO_ENV'] == 'mock' and mcp['SYNDIGO_BASE_URL'] == 'http://127.0.0.1:4010'
origin=mcp['MOCK_UI_PUBLIC_URL']
url=urlsplit(origin)
assert url.scheme == 'http' and url.port == 4010 and not ipaddress.ip_address(url.hostname).is_loopback
info=json.loads(subprocess.check_output(['ip','-j','-4','addr','show','dev','eth0']))
assert any(addr['local']==url.hostname for link in info for addr in link['addr_info'])
assert mcp['SYNDIGO_ASSET_BASE_URL'] == origin + '/assets'
seed = Path('/opt/syndigo-demo/mock-syndigo/seed')
runtime_seeds = ('attributes', 'feedback', 'history', 'products', 'recipients',
                 'manufacturer-evidence', 'editorial-sources', 'packaging-research',
                 'additional-sources', 'game-case-sources', 'taxonomy')
assert {p.name for p in seed.iterdir()} == {n + '.json' for n in runtime_seeds}
print(f'Root-only env permissions, application credentials, service bindings, health, LAN origins and {len(runtime_seeds)} runtime seeds verified.')
print('Product writes', mcp['SYNDIGO_ALLOW_WRITES'])
PY
