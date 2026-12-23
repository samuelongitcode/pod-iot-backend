#!/usr/bin/env bash
# Installs the pull-based deploy timer (run once on the server, as root, from the repository clone).
set -euo pipefail
cd "$(dirname "$0")/.."
command -v jq >/dev/null || apt-get install -y jq
command -v flock >/dev/null || apt-get install -y util-linux
dir=$(pwd)
sed "s#/opt/pod-iot#${dir}#g" deploy/systemd/pod-iot-deploy.service > /etc/systemd/system/pod-iot-deploy.service
cp deploy/systemd/pod-iot-deploy.timer /etc/systemd/system/pod-iot-deploy.timer
systemctl daemon-reload
systemctl enable --now pod-iot-deploy.timer
echo "Installed. Status: systemctl list-timers pod-iot-deploy.timer · Log: journalctl -u pod-iot-deploy -f"
