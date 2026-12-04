#!/bin/bash
# Run as root in the newly provisioned guest after extracting its runtime bundle.
set -euo pipefail
[[ $(id -u) == 0 && $(hostname -s) == syndigo-demo ]]
cd /opt/syndigo-demo
# A previous release shipped this generated supplier sheet alongside its catalog.
# Remove that retired application fixture when upgrading an existing guest.
[[ -f mock-syndigo/seed/editorial-sources.json && -f mock-syndigo/seed/manufacturer-evidence.json ]]
rm -f -- mock-syndigo/seed/supplier-evidence.json
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y --no-install-recommends ca-certificates curl git build-essential python3 iproute2 xz-utils
version=v24.23.0
case "$(dpkg --print-architecture)" in
    amd64) arch=x64; checksum=2fc22187ff0f84142061112bb34fa8e1f5161172f0735b8aa98ba45917fa2369 ;;
    arm64) arch=arm64; checksum=2887a787e600588c0bac69748f8544b5627aff1e6957634225e6f59940297d7b ;;
    *) echo 'The guest architecture requires a matching pinned Node distribution.' >&2; exit 1 ;;
esac
if [[ $(/usr/local/bin/node -v 2>/dev/null || true) != "$version" ]]; then
    archive=$(mktemp)
    trap 'rm -f "$archive"' EXIT
    curl -fSL --retry 3 -o "$archive" "https://nodejs.org/dist/$version/node-$version-linux-$arch.tar.xz"
    echo "$checksum  $archive" | sha256sum -c -
    tar -xJf "$archive" -C /usr/local --strip-components=1
fi
export PATH="/usr/local/bin:$PATH"
for project in mock-syndigo syndigo-mcp; do
    (cd "$project" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
done
if ! id demo >/dev/null 2>&1; then
    useradd --system --create-home --home-dir /var/lib/syndigo-demo --shell /usr/sbin/nologin demo
fi
install -m 755 deploy/guest-env.py /usr/local/sbin/syndigo-demo-env
install -m 755 deploy/guest-verify.sh /usr/local/sbin/syndigo-demo-verify
cat > /etc/systemd/system/syndigo-demo-env.service <<'UNIT'
[Unit]
Description=Prepare Syndigo demo service environment
Wants=network-online.target
After=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/syndigo-demo-env
RemainAfterExit=yes
UNIT
write_unit() {
    local unit=$1 package=$2 env=$3 entry=$4
    cat > "/etc/systemd/system/$unit.service" <<UNIT
[Unit]
Description=$unit
Requires=syndigo-demo-env.service
After=syndigo-demo-env.service
[Service]
User=demo
Group=demo
WorkingDirectory=/opt/syndigo-demo/$package
EnvironmentFile=/etc/syndigo-demo/$env.env
ExecStart=/usr/local/bin/node $entry
Restart=on-failure
RestartSec=2
NoNewPrivileges=true
UMask=0077
[Install]
WantedBy=multi-user.target
UNIT
}
write_unit mock-syndigo mock-syndigo mock dist/src/server.js
write_unit syndigo-mcp-http syndigo-mcp mcp dist/http.js
systemctl daemon-reload
systemctl start syndigo-demo-env.service
systemctl enable mock-syndigo.service syndigo-mcp-http.service
systemctl restart mock-syndigo.service syndigo-mcp-http.service
