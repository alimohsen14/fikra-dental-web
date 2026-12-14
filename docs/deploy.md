# نشر فكرة على سيرفر حقيقي

دليل خطوة بخطوة، من سيرفر فاضي لحد ما العيادات تفوت. كل أمر بصندوق لحاله: انسخه، شغّله، وتأكد إنه نجح قبل اللي بعده.

**الشكل النهائي:**

```
الإنترنت ──> Caddy (80/443, HTTPS تلقائي)
               ├── app.<الدومين>  -> ملفات الواجهة (apps/web/dist)
               └── api.<الدومين>  -> NestJS على 127.0.0.1:3000 (مش مفتوح لبرّا)
                                      └── Postgres بـ Docker على 127.0.0.1:5432 (مش مفتوح لبرّا)
الملفات المرفوعة: /opt/fikra-data/uploads      النسخ الاحتياطي: /opt/fikra-data/backups
```

ملفات النشر بالمشروع:

| الملف | شو بيعمل |
|---|---|
| `docker-compose.prod.yml` | قاعدة البيانات، البورت مربوط على `127.0.0.1` بس |
| `deploy/Caddyfile` | HTTPS + الواجهة + توجيه الـ API + هيدرز الأمان |
| `deploy/fikra-api.service` | تشغيل الـ API كخدمة (بيقوم لحاله بعد إعادة التشغيل) |
| `deploy/backup.sh` | نسخة يومية للداتابيز والملفات المرفوعة |
| `deploy/update.sh` | نشر تحديث جديد من GitHub |

---

## 0. شو لازم تشتري

1. **سيرفر:** Hetzner Cloud، نوع **CX23** (2 vCPU، 4GB رام، 40GB)، بألمانيا (Falkenstein أو Nuremberg)، Ubuntu 24.04، مع **Backups** مفعّلة. لو مش متوفر: **CAX11** (Arm). وفعّل Firewall من Hetzner يسمح بس بـ TCP 22 و 80 و 443 و ICMP.
2. **دومين:** من Cloudflare Registrar (أو أي مسجّل). الواجهة والـ API لازم يكونوا على **نفس الدومين** (`app.` و `api.`)، وإلا تسجيل الدخول بيطير كل 15 دقيقة.

بهالدليل: `<IP>` = عنوان السيرفر، و `fikra-example.com` = الدومين تبعك. بدّلهم.

## 1. DNS

بلوحة الدومين أضف سجلين **A**:

| Name | Value |
|---|---|
| `app` | `<IP>` |
| `api` | `<IP>` |

لو الدومين على Cloudflare: خلي **Proxy status = DNS only** (الغيمة الرمادية). لو خليتها برتقالية، كل الطلبات بتبين جاية من Cloudflare والـ rate limit بيخرب.

تأكد من جهازك (ممكن تاخذ دقائق):
```
nslookup api.fikra-example.com
```

## 2. أول دخول وتأمين السيرفر

من جهازك:
```
ssh root@<IP>
```

حدّث النظام:
```
apt update && apt upgrade -y
```

اعمل مستخدم `fikra` (هو اللي بيشغّل التطبيق). رح يسألك كلمة سر: اختار وحدة قوية واحفظها عندك، هي لـ `sudo` بس:
```
adduser fikra
```
```
usermod -aG sudo fikra
```

انسخ مفتاح الـ SSH إله:
```
rsync --archive --chown=fikra:fikra ~/.ssh /home/fikra
```

امنع الدخول بـ root وبكلمة سر (بس بالمفتاح):
```
printf 'PermitRootLogin no\nPasswordAuthentication no\n' > /etc/ssh/sshd_config.d/99-fikra.conf
```
```
systemctl restart ssh
```

**قبل ما تسكّر هالنافذة**، افتح Terminal ثاني وجرّب:
```
ssh fikra@<IP>
```
لو دخلت، كمّل من هون. كل اللي بعد هيك بيتنفذ كـ `fikra`.

جدار الحماية جوا السيرفر (طبقة ثانية مع Firewall تبع Hetzner):
```
sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw allow 443/udp
```
```
sudo ufw --force enable
```

ذاكرة احتياطية (swap) 2GB، عشان البناء ما يوقع:
```
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
```
```
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

خلي ساعة السيرفر UTC (التطبيق بيخزن UTC وبيعرض بتوقيت الخليل لحاله):
```
timedatectl
```

## 3. تنصيب البرامج

**Docker:**
```
curl -fsSL https://get.docker.com | sudo sh
```
```
sudo usermod -aG docker fikra
```
اطلع وارجع ادخل (`exit` ثم `ssh fikra@<IP>`) عشان تنطبق. تأكد:
```
docker run --rm hello-world
```

**Node 22 و pnpm:**
```
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
```
```
sudo apt install -y nodejs
```
```
sudo corepack enable
```
```
node -v
```

**Caddy** (من المستودع الرسمي):
```
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
```
```
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
```
```
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
```
```
sudo chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
```
```
sudo apt update && sudo apt install -y caddy
```

## 4. الكود والمجلدات

```
sudo mkdir -p /opt/fikra /opt/fikra-data/uploads /opt/fikra-data/backups
```
```
sudo chown -R fikra:fikra /opt/fikra /opt/fikra-data && chmod 700 /opt/fikra-data
```
```
git clone https://github.com/alimohsen14/fikra-dental-web.git /opt/fikra
```
```
cd /opt/fikra
```

## 5. الأسرار وملفات الإعدادات

هالأمر الواحد بيولّد **كل الأسرار جديدة وعشوائية على السيرفر نفسه** (ولا واحد من `.env.example`) وبيكتب الملفين. أول سطر: حط الدومين تبعك.

```
DOMAIN=fikra-example.com
PG_PASS=$(openssl rand -hex 24); APP_PASS=$(openssl rand -hex 24)
cat > /opt/fikra/.env <<EOF
POSTGRES_USER=fikra
POSTGRES_PASSWORD=$PG_PASS
POSTGRES_DB=fikra_dental
EOF
cat > /opt/fikra/apps/api/.env <<EOF
NODE_ENV=production
DATABASE_URL=postgresql://fikra:$PG_PASS@127.0.0.1:5432/fikra_dental
TENANT_DATABASE_URL=postgresql://fikra_app:$APP_PASS@127.0.0.1:5432/fikra_dental
JWT_SECRET=$(openssl rand -hex 32)
TOTP_ENCRYPTION_KEY=$(openssl rand -base64 32)
PORT=3000
LISTEN_HOST=127.0.0.1
TRUST_PROXY=1
CORS_ORIGINS=https://app.$DOMAIN
PUBLIC_WEB_URL=https://app.$DOMAIN
UPLOAD_DIR=/opt/fikra-data/uploads
AUTO_CONFIRM_WINDOW_HOURS=24
WHATSAPP_PROVIDER=dummy
MESSAGE_SCHEDULER=on
WHATSAPP_SEND_IMMEDIATELY=0
TERMS_ENFORCED=true
META_WA_VERIFY_TOKEN=$(openssl rand -hex 32)
META_WA_APP_SECRET=
EOF
echo "VITE_API_URL=https://api.$DOMAIN" > /opt/fikra/apps/web/.env.production.local
chmod 600 /opt/fikra/.env /opt/fikra/apps/api/.env
```

تأكد إنهم انكتبوا (بيطبع الأسماء بس، مش القيم):
```
cut -d= -f1 /opt/fikra/apps/api/.env
```

**مهم جداً: احفظ نسخة من الأسرار برّا السيرفر.** اعرض الملف:
```
cat /opt/fikra/apps/api/.env
```
وانسخ محتواه كله لـ password manager (Bitwarden، 1Password، ...)، وخصوصاً **`TOTP_ENCRYPTION_KEY`**: لو ضاع، توكنات واتساب المحفوظة وتحقق الخطوتين تبعك بيخربوا ولا بينصلحوا، حتى لو عندك نسخة الداتابيز. لا تبعته لحدا ولا تحطه بـ git أو بالشات.

## 6. قاعدة البيانات

```
docker compose -f docker-compose.prod.yml up -d
```

تأكد إنها على `127.0.0.1` بس (لازم تشوف `127.0.0.1:5432->5432/tcp`):
```
docker ps --format '{{.Names}} {{.Ports}}'
```

نزّل الحزم وابني الجداول:
```
pnpm install --frozen-lockfile
```
```
pnpm --filter api exec prisma generate
```
```
pnpm --filter api exec prisma migrate deploy
```

حط كلمة سر لدور `fikra_app` (الدور المقيّد اللي عليه RLS). الأمر بياخذها من الملف لحاله:
```
APP_PASS=$(sed -n 's#^TENANT_DATABASE_URL=postgresql://fikra_app:\([^@]*\)@.*#\1#p' apps/api/.env); docker exec fikra-db psql -U fikra -d fikra_dental -c "ALTER ROLE fikra_app PASSWORD '$APP_PASS'"
```
لازم يطبع `ALTER ROLE`.

## 7. البناء وتشغيل الـ API

```
pnpm --filter api build && pnpm --filter web build
```
```
sudo cp deploy/fikra-api.service /etc/systemd/system/
```
```
sudo systemctl daemon-reload && sudo systemctl enable --now fikra-api
```

تأكد إنه شغال (لازم `{"status":"ok","database":"up"}`):
```
curl -s http://127.0.0.1:3000/health
```
لو لا، شوف السبب:
```
journalctl -u fikra-api -n 50 --no-pager
```

## 8. HTTPS مع Caddy

```
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile
```
```
sudo sed -i "s/example\.com/fikra-example.com/g" /etc/caddy/Caddyfile
```
```
sudo systemctl reload caddy
```

بعد دقيقة (Caddy بيطلب الشهادات لحاله):
```
curl -s https://api.fikra-example.com/health
```
وافتح `https://app.fikra-example.com` بالمتصفح.

## 9. حساب أدمن المنصة (إلك)

بيطلع QR تمسحه بتطبيق المصادقة، وكلمة سر مؤقتة وأكواد استرجاع **مرة وحدة**: احفظهم بالـ password manager.
```
pnpm --filter api admin:create ali "Ali Mohsen"
```

## 9.1 داتا تجريبية (اختياري) وتصفير قبل أول عيادة حقيقية

**للتجربة بس.** الداتا الجاهزة فيها كلمات سر معروفة (`Demo-Pass-12345`)، فما تعطي الرابط لحدا طول ما هي موجودة. الداتابيز لازم تكون فاضية:
```
cd /opt/fikra && NODE_ENV=development pnpm --filter api seed:demo
```

**التصفير** (بيمسح كل الداتا والصور، وبيرجع السيرفر كأنه جديد). اعمله **قبل** ما تفوت أول عيادة حقيقية، ومرة وحدة بس:
```
sudo systemctl stop fikra-api
```
```
cd /opt/fikra && docker compose -f docker-compose.prod.yml down -v
```
```
rm -rf /opt/fikra-data/uploads/* /opt/fikra-data/backups/*
```
```
docker compose -f docker-compose.prod.yml up -d
```
```
pnpm --filter api exec prisma migrate deploy
```
ارجع حط كلمة سر `fikra_app` (نفس أمر الخطوة 6):
```
APP_PASS=$(sed -n 's#^TENANT_DATABASE_URL=postgresql://fikra_app:\([^@]*\)@.*#\1#p' apps/api/.env); docker exec fikra-db psql -U fikra -d fikra_dental -c "ALTER ROLE fikra_app PASSWORD '$APP_PASS'"
```
```
sudo systemctl start fikra-api
```
وارجع اعمل حساب الأدمن (الخطوة 9). الأسرار بـ `.env` ما بتتغير، فما في داعي تحفظها من جديد.

## 10. فحوصات الأمان (من جهازك، مش من السيرفر)

هدول **لازم يفشلوا** (timeout أو refused):
```
nc -zv -w 5 <IP> 5432
```
```
nc -zv -w 5 <IP> 3000
```

وهاد لازم يحوّل لـ https (`308`):
```
curl -sI http://app.fikra-example.com | head -1
```

## 11. النسخ الاحتياطي

ثلاث طبقات:
1. **`deploy/backup.sh` كل ليلة** على السيرفر: نسخة من الداتابيز (`pg_dump`، ملف `db_<التاريخ>.dump`) ومجلد للملفات المرفوعة (`uploads_<التاريخ>/`)، بيحتفظ بآخر 14 يوم. كل مجلد فيه الصور زي ما كانت بذاك اليوم، بس الصورة اللي ما تغيرت ما بتنسخ مرة ثانية (hard link)، فكل صورة بتاخذ مكانها مرة وحدة بس مهما كثرت الليالي.
2. **Hetzner Backups** (اللي فعّلتها وقت الشراء): نسخة يومية من السيرفر كله، ومعها ملفات الطبقة 1، محفوظة برّا السيرفر.
3. **نسخة على جهازك** مرة بالأسبوع (تحت).

و **`TOTP_ENCRYPTION_KEY`** بالـ password manager (الخطوة 5). بدونه النسخ ما بتنفع كاملة.

جرّب السكربت مرة:
```
/opt/fikra/deploy/backup.sh
```
```
ls -lh /opt/fikra-data/backups
```

شغّله كل ليلة الساعة 3 UTC:
```
(crontab -l 2>/dev/null; echo '0 3 * * * /opt/fikra/deploy/backup.sh >> /opt/fikra-data/backups/backup.log 2>&1') | crontab -
```

نسخة على جهازك (من جهازك):
```
rsync -avH fikra@<IP>:/opt/fikra-data/backups/ ~/fikra-backups/
```

**جرّب ترجّع نسخة** مرة وحدة على الأقل (على داتابيز تجربة، ما بتلمس الحقيقية):
```
docker exec fikra-db createdb -U fikra restore_test
```
```
docker exec -i fikra-db pg_restore -U fikra -d restore_test --no-owner < "$(ls -t /opt/fikra-data/backups/db_*.dump | head -1)"
```
```
docker exec fikra-db psql -U fikra -d restore_test -c 'SELECT count(*) FROM "Clinic"'
```
```
docker exec fikra-db dropdb -U fikra restore_test
```

**لو صارت مصيبة وبدك ترجّع فعلاً:** وقّف الـ API (`sudo systemctl stop fikra-api`)، رجّع الداتابيز بـ `pg_restore --clean --if-exists -d fikra_dental`، رجّع الملفات المرفوعة بـ `rsync -a --delete /opt/fikra-data/backups/uploads_<التاريخ>/ /opt/fikra-data/uploads/`، تأكد إن `apps/api/.env` فيه نفس `TOTP_ENCRYPTION_KEY`، وشغّل الـ API.

### نسخة لعيادة وحدة

كل العيادات بداتابيز وحدة، فالنسخة الليلية فيها كلهم. **العادي:** المالك بينزّل نسخته بنفسه من الإعدادات، زر "تنزيل نسخة من بياناتي" (ملف مضغوط فيه Excel وصور الأشعة والشيكات).

**لو بدّه بياناته زي ما كانت بنسخة قديمة** (أو ما بيقدر يدخل)، طلّعها على السيرفر بنفس الشكل، لعيادته بس. رجّع النسخة على داتابيز تجربة (ما بتلمس الحقيقية):
```
docker exec fikra-db createdb -U fikra restore_test
```
```
docker exec -i fikra-db pg_restore -U fikra -d restore_test --no-owner < /opt/fikra-data/backups/db_<التاريخ>.dump
```
طلّع ملف العيادة من النسخة، مع صور نفس اليوم (اسمها أو جزء منه، ولو طلع أكثر من وحدة بيعطيك الـ id):
```
cd /opt/fikra && pnpm --filter api export:clinic "اسم العيادة" --db restore_test --uploads /opt/fikra-data/backups/uploads_<التاريخ> --out /opt/fikra-data/exports
```
(الأمر بيقرا من مجلد الباك أب بس، ما بيغيّر فيه إشي.)
(بدون `--db` و `--uploads` بيطلعها من الداتابيز الحالية.) نزّله على جهازك وابعته للمالك:
```
scp fikra@<IP>:/opt/fikra-data/exports/fikra-*.zip ~/Downloads/
```
**صور عيادة وحدة انمسحت بالغلط؟** أسماء الملفات بتبلش بالـ id تبع العيادة، فبترجّع صورها هي بس من مجلد ليلة معيّنة (بيضيف الناقص بس، ما بيمسح ولا بيغيّر إشي موجود، والعيادات الثانية ما بتنلمس):
```
rsync -a --ignore-existing --include='*/' --include='<id العيادة>-*' --exclude='*' /opt/fikra-data/backups/uploads_<التاريخ>/ /opt/fikra-data/uploads/
```

وبعدين نظّف، لأنه فيه بيانات مرضى:
```
rm -rf /opt/fikra-data/exports && docker exec fikra-db dropdb -U fikra restore_test
```

## 12. تحديثات جاية

لما ينضاف إشي جديد على `main`:
```
ssh fikra@<IP>
```
```
/opt/fikra/deploy/update.sh
```

السكربت بيعمل: نسخة احتياطية، `git pull`، تنصيب الحزم، `prisma migrate deploy` (الـ migrations الجديدة بس، ما بيمسح إشي)، بناء الـ API والواجهة، وإعادة تشغيل الـ API. بيسألك كلمة سر `fikra` لإعادة التشغيل.

لو الـ API ما قام بعد التحديث:
```
journalctl -u fikra-api -n 100 --no-pager
```

## 13. واتساب (لاحقاً)

هلأ `WHATSAPP_PROVIDER=dummy`: الرسائل بتنسجل وما بتنبعت، وأزرار المحاكاة بتظهر للعيادات. لما يجهز حساب Meta:
1. عبّي `META_WA_TOKEN` و `META_WA_PHONE_NUMBER_ID` و `META_WA_APP_SECRET` و (للقوالب) `META_WA_CONFIRM_MODE=template` و `META_WA_TEMPLATE_NAME` بـ `apps/api/.env`.
2. غيّر `WHATSAPP_PROVIDER=meta`.
3. بلوحة Meta: الـ Callback URL هو `https://api.fikra-example.com/webhooks/whatsapp` والـ Verify token هو قيمة `META_WA_VERIFY_TOKEN` من الملف.
4. `sudo systemctl restart fikra-api`.

## أوامر مفيدة

| بدك | الأمر |
|---|---|
| سجل الـ API مباشر | `journalctl -u fikra-api -f` |
| إعادة تشغيل الـ API | `sudo systemctl restart fikra-api` |
| سجل Caddy | `journalctl -u caddy -n 50 --no-pager` |
| حالة الداتابيز | `docker ps` |
| المساحة | `df -h /` و `du -sh /opt/fikra-data/*` |
