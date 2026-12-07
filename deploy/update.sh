#!/usr/bin/env bash
# Deploy the latest code from GitHub (main). Run on the server as the fikra user:  /opt/fikra/deploy/update.sh
# Steps: back up, pull, install, apply new migrations, build API and web, restart the API.
set -euo pipefail
cd /opt/fikra

echo "== 1/6 backup before updating"
./deploy/backup.sh

echo "== 2/6 pull the latest code"
git pull --ff-only origin main

echo "== 3/6 install packages"
pnpm install --frozen-lockfile

echo "== 4/6 database: generate the client and apply new migrations"
pnpm --filter api exec prisma generate --no-hints
pnpm --filter api exec prisma migrate deploy

echo "== 5/6 build (the web build reads VITE_API_URL from apps/web/.env.production.local)"
pnpm --filter api build
pnpm --filter web build

echo "== 6/6 restart the API"
sudo systemctl restart fikra-api
sleep 3
systemctl is-active fikra-api
echo "Done. Check: curl -s https://api.<your-domain>/health"
