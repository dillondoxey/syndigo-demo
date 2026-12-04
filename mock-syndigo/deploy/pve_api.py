"""Project-scoped Proxmox API access with a pinned LAN node certificate."""
import hashlib
import http.client
import json
from pathlib import Path
import ssl
from urllib.parse import urlencode

ENV_FILE = Path(__file__).with_name('.env')


def local_settings(path=ENV_FILE):
    try:
        lines = path.read_text().splitlines()
    except FileNotFoundError:
        raise SystemExit('Copy deploy/.env.example to deploy/.env and fill in the local settings.') from None
    # Read literally so passwords can contain shell metacharacters and equals signs.
    settings = dict(line.split('=', 1) for line in lines if line.strip() and not line.lstrip().startswith('#'))
    for key in ('PVE_HOST', 'PVE_NODE', 'PVE_USERNAME', 'PVE_PASSWORD', 'PVE_CERT_SHA256'):
        if not settings.get(key):
            raise SystemExit(f'Missing local setting: {key}')
    return settings


class PveError(Exception):
    def __init__(self, status, detail):
        self.status = status
        super().__init__(f'PVE API {status}: {detail}')


class Pve:
    def __init__(self):
        self.settings = local_settings()
        self.headers = {}
        user = self.settings['PVE_USERNAME'].split('@')[0]
        password = self.settings['PVE_PASSWORD']
        for realm in ('pam', 'pve'):
            try:
                auth = self.call('POST', '/access/ticket', {'username': user + '@' + realm, 'password': password})
                break
            except PveError as error:
                if error.status != 401:
                    raise
        else:
            raise SystemExit('The two documented Proxmox login realms both rejected the supplied credentials.')
        if not auth.get('CSRFPreventionToken') or auth.get('NeedTFA'):
            raise SystemExit('The Proxmox account requires an interactive authentication step.')
        self.headers = {'Cookie': 'PVEAuthCookie=' + auth['ticket'], 'CSRFPreventionToken': auth['CSRFPreventionToken']}

    def call(self, method, path, params=None):
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        with_connection = http.client.HTTPSConnection(self.settings['PVE_HOST'], 8006, timeout=20, context=ctx)
        try:
            with_connection.connect()
            cert = with_connection.sock.getpeercert(binary_form=True)
            if hashlib.sha256(cert).hexdigest() != self.settings['PVE_CERT_SHA256']:
                raise SystemExit('Proxmox certificate fingerprint changed. Verify the LAN node certificate.')
            args = urlencode(params or {})
            target = '/api2/json' + path
            if method == 'GET' and args:
                target += '?' + args
            with_connection.request(method, target, body=args if method != 'GET' else None,
                                    headers={'Content-Type': 'application/x-www-form-urlencoded', **self.headers})
            response = with_connection.getresponse()
            raw = response.read()
            if response.status != 200:
                detail = response.reason
                # Ticket errors and responses can contain identity or authentication details.
                if path == '/access/ticket':
                    detail = 'login rejected'
                raise PveError(response.status, detail)
            return json.loads(raw)['data']
        finally:
            with_connection.close()


if __name__ == '__main__':
    api = Pve()
    next_id = api.call('GET', '/cluster/nextid')
    stores = api.call('GET', f"/nodes/{api.settings['PVE_NODE']}/storage")
    print('Authenticated to', api.settings['PVE_HOST'], '| Next available CTID:', next_id)
    for store in stores:
        if store.get('active') and any(t in store['content'].split(',') for t in ('rootdir', 'vztmpl')):
            print('Active storage:', store['storage'], '| Content:', store['content'])
