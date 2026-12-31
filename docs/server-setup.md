# Self-hosting on an Ubuntu VPS (Next.js + Postgres on the same server)

Replaces the Vercel + Supabase setup. **Everything lives on this one server**: the Postgres database and the driver
documents (stored in a private folder on disk, `DOCUMENTS_DIR`, see §6). Supabase is no longer needed; if you do want to
keep using Supabase Storage instead, leave `DOCUMENTS_DIR` empty and set the `SUPABASE_*` variables.

Replace `example.nl` with the real domain throughout. Commands starting `sudo` run as an admin user on
the server; the app itself runs as an unprivileged `ecram` user. Nothing in this guide has been run on
your server yet.

**Order of work:** build and test the new server on its IP address first (§1–§8, no DNS change, the live
site is untouched) → rehearse the data move (§9) → cutover on a quiet moment (§11) → DNS (§12).

## 0. What you need

- Ubuntu 22.04/24.04 VPS, **≥ 2 vCPU and 4 GB RAM** (`next build` needs ~2 GB; with 2 GB RAM add 2 GB swap, §1). 40 GB disk.
- The server's public IPv4 address, and SSH access as a sudo user (key-based).
- GoDaddy login for the domain (§12).
- The repo is public, so the server clones it over HTTPS (§5).
- Your Resend key and sending address (and `IP_HASH_SALT` if you are moving an existing site).

## 1. Base system and firewall

```bash
sudo apt update && sudo apt -y upgrade
sudo apt -y install ufw fail2ban unattended-upgrades git curl ca-certificates build-essential nginx
sudo dpkg-reconfigure -plow unattended-upgrades          # accept: automatic security updates

# Firewall: SSH, HTTP, HTTPS only. Postgres is never exposed.
sudo ufw allow OpenSSH && sudo ufw allow 'Nginx Full' && sudo ufw --force enable

# Only if the server has 2 GB RAM or less: swap so the build doesn't get killed
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

Harden SSH if it isn't already: key login only (`PasswordAuthentication no` in `/etc/ssh/sshd_config`,
then `sudo systemctl reload ssh`). **Keep a second SSH session open while you change this.**

## 2. Node.js 24

The repo pins Node 24 (`.nvmrc`); Ubuntu's own package is older (Node 22). Install the official build for the pinned
version into `/usr/local`, checking its checksum (the systemd unit expects `/usr/local/bin/node`):

```bash
V=v24.21.0; cd /tmp
curl -fsSLO https://nodejs.org/dist/$V/node-$V-linux-x64.tar.xz && curl -fsSLO https://nodejs.org/dist/$V/SHASUMS256.txt
grep " node-$V-linux-x64.tar.xz$" SHASUMS256.txt | sha256sum -c -        # must say: OK
sudo tar -xJf node-$V-linux-x64.tar.xz -C /usr/local --strip-components=1 --no-same-owner
node -v        # v24.21.0
```

## 3. PostgreSQL

Ubuntu 26.04 ships PostgreSQL 18, which is fine for this app (CI uses 17; nothing here is version-specific). On an older Ubuntu use the PGDG repo for 17.

```bash
sudo apt -y install postgresql          # 18 on Ubuntu 26.04
```

Create the database and a dedicated login. Generate the password first (`openssl rand -base64 24`) and keep it:

```bash
sudo -u postgres psql <<'SQL'
create role ecram login password 'PASTE-THE-GENERATED-PASSWORD';
create database ecram owner ecram encoding 'UTF8';
SQL
```

Postgres listens on localhost only by default (`listen_addresses = 'localhost'`); leave it that way. The app
connects with `postgres://ecram:PASSWORD@127.0.0.1:5432/ecram`. If the password has symbols, URL-encode them.

## 4. The `ecram` user and app folder

```bash
sudo adduser --system --group --home /home/ecram --shell /bin/bash ecram
sudo mkdir -p /srv/ecram-execs && sudo chown ecram:ecram /srv/ecram-execs
```

Let `ecram` restart only its own service (used by `scripts/deploy.sh`):

```bash
echo 'ecram ALL=(root) NOPASSWD: /usr/bin/systemctl restart ecram-execs' | sudo tee /etc/sudoers.d/ecram-execs
sudo chmod 440 /etc/sudoers.d/ecram-execs
```

## 5. Get the code

The repository is public, so the server clones it over HTTPS — no deploy key needed. (If it is ever made private, add a
read-only deploy key and switch the remote to SSH.)

```bash
sudo -u ecram git clone https://github.com/TahaNaqv/ecram-execs-nextjs.git /srv/ecram-execs
```

## 6. Environment file

```bash
sudo -u ecram cp /srv/ecram-execs/.env.example /srv/ecram-execs/.env
sudo -u ecram chmod 600 /srv/ecram-execs/.env
sudo -u ecram nano /srv/ecram-execs/.env
```

Set at least:

| Variable | Value |
|---|---|
| `DATABASE_URL` and `DATABASE_URL_DIRECT` | `postgres://ecram:PASSWORD@127.0.0.1:5432/ecram` (both the same here) |
| `SITE_URL` | `https://example.nl` |
| `DOCUMENTS_DIR` | `/var/lib/ecram-execs/documents` — where driver documents are stored (create it first, below). Download and upload links are signed with a key derived from `DOCUMENTS_SECRET` (or `IP_HASH_SALT` if that is unset): **treat it as a secret and don't rotate it casually** (links in use stop working). Optional: `DOCUMENTS_MIN_FREE_MB` (default 2048) — uploads are refused when free disk would fall below this. **Also read when the site is built**: the application form shows its upload fields only if it was built with `DOCUMENTS_DIR` set, so after adding or changing it run `scripts/deploy.sh` (a rebuild), not just a restart. |
| `RESEND_API_KEY`, `EMAIL_FROM`, `NOTIFY_EMAIL_TO` | unchanged; the sending domain must be verified in Resend |
| `IP_HASH_SALT` | copy the current value (or `openssl rand -hex 32` for a new one — rate-limit history just resets) |
| `CORPORATE_OTP_SECRET` | **new**: `openssl rand -hex 32` |
| `KVK_API_KEY` | optional, when issued |

Create the documents folder (private to the app user, outside the git checkout so a deploy never touches it):

```bash
sudo install -d -m 700 -o ecram -g ecram /var/lib/ecram-execs /var/lib/ecram-execs/documents
```

Remove the Gmail `SMTP_*` lines if Resend is configured. Values with spaces need quotes
(`EMAIL_FROM="Ecram Execs <bookings@example.nl>"`). `.env` is git-ignored and must never be committed.

## 7. Install, migrate, build

First time only — the database is empty, so this creates the whole schema (migrations 0000–0007):

```bash
cd /srv/ecram-execs
sudo -u ecram npm ci --no-audit --no-fund
sudo -u ecram npm run db:migrate:prod                 # dry run: host should be 127.0.0.1, 8 pending
sudo -u ecram npm run db:migrate:prod -- --apply
sudo -u ecram npm run build
```

> If you are going to restore existing data (§9), **skip the `--apply` above** — restore first, then migrate.

Create an admin login (only if you are *not* restoring existing admin users):

```bash
sudo -u ecram node --env-file=.env scripts/create-admin.mts you@example.nl "Your Name"
```

## 8. Run it as a service, behind nginx

```bash
sudo cp /srv/ecram-execs/deploy/ecram-execs.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now ecram-execs
systemctl status ecram-execs --no-pager
curl -I http://127.0.0.1:3000/en            # 200

sudo cp /srv/ecram-execs/deploy/nginx-ecram-execs.conf /etc/nginx/sites-available/ecram-execs
sudo sed -i 's/example\.nl/YOUR-DOMAIN/g' /etc/nginx/sites-available/ecram-execs
sudo ln -s /etc/nginx/sites-available/ecram-execs /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx
```

Test through nginx **before DNS**, using the server IP and a Host header:

```bash
curl -I -H 'Host: example.nl' http://SERVER-IP/en        # 200, with the security headers
```

Logs: `journalctl -u ecram-execs -f` (app), `/var/log/nginx/error.log`.

> **Do not start the app with `-H 127.0.0.1`.** With the host bound that way, Next.js rewrites the translated Dutch URLs
> to itself and `/nl/rijd-met-ons` / `/nl/zakelijke-partner` answer with a redirect loop (found on the real server).
> The firewall (default-deny) keeps port 3000 closed to the internet instead.

## 9. (Optional) Move existing data from Supabase

> **Skip this section for a fresh start.** It applies only when an existing Supabase database has data to carry over.
> Driver documents already in Supabase Storage are not covered by it (they would need copying into `DOCUMENTS_DIR`).

You need Supabase's **session pooler** connection string (port 5432, same as in the old `.env`). The server's `pg_dump` (installed with PostgreSQL in §3) must be at least as new as Supabase's Postgres; 18 is.

```bash
# On the new server. The password is in the connection string, so keep this out of shell history/shared logs.
export OLD='postgres://postgres.XXXX:PASSWORD@aws-0-eu-central-1.pooler.supabase.com:5432/postgres'
pg_dump "$OLD" --format=custom --no-owner --no-privileges --schema=public --schema=drizzle -f /tmp/ecram.dump
ls -lh /tmp/ecram.dump

# Restore into the empty `ecram` database (do this INSTEAD of §7's --apply)
export NEW='postgres://ecram:PASSWORD@127.0.0.1:5432/ecram'
pg_restore --no-owner --no-privileges --dbname="$NEW" /tmp/ecram.dump
```

An error that `schema "public" already exists` is expected and harmless. After the restore, the migration
history is Supabase's (0000–0006), so the migrate step applies only 0007:

```bash
cd /srv/ecram-execs
sudo -u ecram npm run db:migrate:prod                 # exactly ONE pending: 0007_corporate_partner
sudo -u ecram npm run db:migrate:prod -- --apply
```

Verify the data arrived (compare with the same queries on Supabase):

```bash
psql "$NEW" -c "select 'quote_requests', count(*) from quote_requests union all select 'driver_applications', count(*) from driver_applications union all select 'admin_users', count(*) from admin_users union all select 'drivers', count(*) from drivers union all select 'request_events', count(*) from request_events;"
psql "$NEW" -c "select count(*) from drizzle.__drizzle_migrations;"      # 8
```

Then restart the app (`sudo systemctl restart ecram-execs`), sign in at `/admin` on the new server, open a
couple of old requests and a driver application with documents. **Delete `/tmp/ecram.dump` when done** (it
contains personal data): `shred -u /tmp/ecram.dump`.

The first run is a **rehearsal**: it shows the steps work and how long the dump takes. Redo it at cutover (§11)
so no requests submitted in between are lost.

## 10. HTTPS and backups

DNS must already point at this server before HTTPS (§12). Then:

```bash
sudo apt -y install certbot python3-certbot-nginx
sudo certbot --nginx -d example.nl -d www.example.nl --redirect --agree-tos -m you@example.nl
sudo certbot renew --dry-run                        # renewal is automatic via a systemd timer
```

Check that `X-Forwarded-For` handling survived certbot's edit: `sudo nginx -T | grep -n X-Forwarded-For`
should show the `$remote_addr` lines in the HTTPS block as well.

Nightly backup (14 days kept locally): the database dump (run as `postgres`) and the driver documents (a tar of
`/var/lib/ecram-execs/documents`, which only root can read — so the script is also run from root's cron):

```bash
sudo mkdir -p /var/backups/ecram && sudo chown postgres:postgres /var/backups/ecram
sudo cp /srv/ecram-execs/deploy/backup-db.sh /usr/local/bin/ecram-backup && sudo chmod 755 /usr/local/bin/ecram-backup
# Separate log files: each user's cron appends to its own (a shared one owned by the other user would break the job)
sudo install -o postgres -g postgres -m 644 /dev/null /var/log/ecram-backup-db.log
echo '15 2 * * * /usr/local/bin/ecram-backup >> /var/log/ecram-backup-db.log 2>&1' | sudo crontab -u postgres -
echo '30 2 * * * /usr/local/bin/ecram-backup >> /var/log/ecram-backup-docs.log 2>&1' | sudo crontab -u root -
sudo -u postgres /usr/local/bin/ecram-backup            # run once now to prove it works
sudo /usr/local/bin/ecram-backup                        # root run: also writes the documents archive
```

Remove abandoned uploads nightly (a document is uploaded before the application is saved, so an applicant who closes
the tab leaves scans behind). Try it as a dry run first:

```bash
cd /srv/ecram-execs && sudo -u ecram node --env-file=.env scripts/sweep-documents.mts
echo '45 3 * * * cd /srv/ecram-execs && node --env-file=.env scripts/sweep-documents.mts --apply >> /home/ecram/sweep.log 2>&1' | sudo crontab -u ecram -
```

### Retention: removing personal data that is past its period

The privacy policy promises how long data is kept (requests 24 months after the last contact, completed or invoiced
bookings 7 years, driver applications that did not become a partnership 12 months, Corporate Partner accounts nobody has
used for 24 months, sign-ups never finished 30 days). `scripts/retention.mts` enforces it; the periods are the `RETENTION`
constants in `lib/retention.ts`, and changing one means changing the policy text too. It does nothing without `--apply`,
removes at most 200 rows per rule per run, and prints references and ids only (no names or emails). Always look at a dry
run first:

```bash
cd /srv/ecram-execs && sudo -u ecram node --env-file=.env scripts/retention.mts
# when the list is what you expect:
(sudo crontab -u ecram -l 2>/dev/null; echo '15 4 * * 0 cd /srv/ecram-execs && node --env-file=.env scripts/retention.mts --apply >> /home/ecram/retention.log 2>&1') | sudo crontab -u ecram -
```

(Written to add to the `ecram` user's crontab, not replace it, so the sweep above keeps running.) A partner account can also be deleted by hand from the admin's Corporate page.

### Moneybird: invoices for approved bookings

Approving a booking makes its invoice in Moneybird, and Moneybird emails it (with its pay link and reminders); cancelling
lets the team credit it from the booking's page (`lib/moneybird`). It stays off until all four of these are in `.env`:

```bash
MONEYBIRD_TOKEN=…                 # a personal API token: moneybird.com/user/applications/new
MONEYBIRD_ADMINISTRATION_ID=…     # the number in the Moneybird web address, moneybird.com/<this>/…
MONEYBIRD_LEDGER_RIDES=…          # revenue account (ledger_account id) for the chauffeur service
MONEYBIRD_LEDGER_EXTRAS=…         # revenue account for the add-ons and the service fee
CRON_SECRET=…                     # openssl rand -hex 24; protects the sweep below
# MONEYBIRD_SINCE=2026-12-01T00:00:00+01:00   # optional: invoice bookings confirmed from this moment on
# Optional: the invoice workflow per kind of invoice, by id (GET …/workflows.json). Without these the workflow is found
# by its name ("3 days", "7 days", "receipt"), else Moneybird's default invoice workflow is used.
# MONEYBIRD_WORKFLOW_CORPORATE_3=…  # companies on a 3-day payment window
# MONEYBIRD_WORKFLOW_CORPORATE_7=…  # companies on a 7-day payment window
# MONEYBIRD_WORKFLOW_PUBLIC=…       # everyone who pays in full on confirmation (due on the invoice date)
```

Ledger ids: `curl -s -H "Authorization: Bearer $MONEYBIRD_TOKEN" https://moneybird.com/api/v2/$MONEYBIRD_ADMINISTRATION_ID/ledger_accounts.json`
(pick revenue accounts whose `allowed_document_types` include `sales_invoice`). Moneybird needs active 9% and 21% sales tax
rates. For customers to pay from the invoice, switch on Moneybird Payments in Moneybird itself.

Only bookings made or confirmed after Moneybird is first used are invoiced by themselves; an older one gets a "Make the
invoice in Moneybird" button on its page. If Moneybird is switched off for a while and on again, delete the
`moneybird_since` row from `app_settings` (or set `MONEYBIRD_SINCE`), or bookings confirmed meanwhile are invoiced too.

Every ten minutes a sweep finishes anything a click could not (Moneybird down, a restart) and reads paid / overdue states
back from Moneybird:

```bash
(sudo crontab -u ecram -l 2>/dev/null; echo '*/10 * * * * cd /srv/ecram-execs && curl -fsS -X POST -H "Authorization: Bearer $(grep ^CRON_SECRET= .env | cut -d= -f2-)" http://127.0.0.1:3000/api/cron/moneybird >> /home/ecram/moneybird.log 2>&1') | sudo crontab -u ecram -
```

### Mollie: paying online after approval

Once a booking is approved, the customer (guest or partner) pays on its booking page through Mollie's payment page; the
payment is recorded on the booking's Moneybird invoice, and the team can refund a cancelled booking from its page
(`lib/mollie`). Off until `.env` has:

```bash
MOLLIE_API_KEY=live_…             # Mollie dashboard → Developers → API keys. A test_ key is refused on the live site.
# MOLLIE_MONEYBIRD_RECORD=off     # only if the accountant connects Mollie in Moneybird (Moneybird then matches payments itself)
# MOLLIE_MONEYBIRD_RECORD=test    # only for an acceptance test with a test_ key: test payments are then written onto the REAL
#                                 # Moneybird invoices (marked paid). Off by default; remove it again when the test is over.
```

`SITE_URL` must be the site's https address (Mollie sends the customer back there, and calls `/api/mollie/webhook`).
Payments are recorded in Moneybird as "payment without proof": check with the accountant that this suits the books.

Every ten minutes a sweep follows payments still under way (a bank transfer takes days), records paid ones in Moneybird
and follows refunds:

```bash
(sudo crontab -u ecram -l 2>/dev/null; echo '*/10 * * * * cd /srv/ecram-execs && curl -fsS -X POST -H "Authorization: Bearer $(grep ^CRON_SECRET= .env | cut -d= -f2-)" http://127.0.0.1:3000/api/cron/payments >> /home/ecram/payments.log 2>&1') | sudo crontab -u ecram -

Introducer self-billing drafts are generated on the 1st, and pending invoices are released after the 48-hour review:

```bash
(sudo crontab -u ecram -l 2>/dev/null; echo '20 6 1 * * cd /srv/ecram-execs && curl -fsS -X POST -H "Authorization: Bearer $(grep ^CRON_SECRET= .env | cut -d= -f2-)" http://127.0.0.1:3000/api/cron/generate-introducer-invoices >> /home/ecram/introducer-invoices.log 2>&1') | sudo crontab -u ecram -
(sudo crontab -u ecram -l 2>/dev/null; echo '*/15 * * * * cd /srv/ecram-execs && curl -fsS -X POST -H "Authorization: Bearer $(grep ^CRON_SECRET= .env | cut -d= -f2-)" http://127.0.0.1:3000/api/cron/auto-release-introducer-invoices >> /home/ecram/introducer-release.log 2>&1') | sudo crontab -u ecram -
```
```

Nginx logs requests without query strings (`/var/log/nginx/ecram.access.log`), so the signed tokens in document links
never land in a log. Backups keep a deleted document for up to 14 days; that is the retention to state in your privacy policy.

**A backup on the same machine is not enough**: also copy `/var/backups/ecram` somewhere else (another server
via `rsync`, or a cloud bucket) — and do a test restore into a scratch database once.

## 11. Cutover (day of the switch)

1. A day before: lower the DNS TTL on GoDaddy (§12) to 10 minutes, so the switch propagates quickly.
2. Pick a quiet hour. **Stop writes on the old site** (e.g. pause/disable the Vercel project, or put up a temporary page) so nothing is submitted while you copy.
3. Repeat §9 against an **empty** database (drop and recreate it: `sudo -u postgres psql -c 'drop database ecram' -c "create database ecram owner ecram encoding 'UTF8'"`), restore, migrate (0007), restart.
4. Smoke-test on the IP (§13).
5. Switch DNS (§12). Get HTTPS (§10) as soon as the domain resolves to the new server.
6. Leave the old Vercel/Supabase project untouched for a week as a fallback. Don't delete anything until the new server has run cleanly through a few days of real traffic and a backup restore has been tested.

## 12. GoDaddy DNS → the server

GoDaddy → **My Products → your domain → DNS** (Manage DNS).

| Type | Name | Value | TTL |
|---|---|---|---|
| **A** | `@` | `SERVER-IPV4` | 10 min (600 s) before cutover, 1 h after |
| **CNAME** | `www` | `@` | same |
| *(only if the server has IPv6)* AAAA | `@` | `SERVER-IPV6` | same |

Steps and cautions:

- **Edit the existing `@` A record** (it may say "Parked", or hold Vercel's `76.76.21.21`) and the existing `www` CNAME (often `cname.vercel-dns.com`); don't add duplicates. A name can have only one CNAME, and a CNAME can't coexist with an A record on the same name.
- **Do not touch `MX`, `TXT` (SPF, DKIM, DMARC, domain verification) or Resend/other `CNAME` records.** They run the email; deleting them breaks mail and Resend's verified domain.
- If GoDaddy "Forwarding" is switched on for the domain, turn it off — it overrides DNS.
- Check propagation: `dig +short example.nl A` and `dig +short www.example.nl` should show the server IP (also try `dig @8.8.8.8 …`). Allow minutes to a few hours. GoDaddy's own nameservers are authoritative, so no nameserver change is needed.
- Once it resolves, run certbot (§10) and open `https://example.nl`.

## 13. Smoke test after cutover

- [ ] `https://example.nl` and `https://www.example.nl` load over HTTPS; `http://` redirects.
- [ ] `/en`, `/nl`, `/en/privacy`, `/en/drive-with-us`, `/en/corporate-partner` all load; language switch works.
- [ ] Submit a quote; the team alert and customer confirmation emails arrive.
- [ ] Corporate Partner: sign up, log in, forgot password — the code and "password changed" emails arrive within a minute (see `docs/rollout-corporate-partner.md`, "Corporate Partner accounts").
- [ ] `/admin` login works; restored requests are visible; a driver application's documents open.
- [ ] Rate limiting sees real visitor IPs: in the DB, `select ip_hash from quote_requests order by created_at desc limit 3` should differ between visitors (not all the same hash).
- [ ] `curl -sI https://example.nl | grep -i -E 'strict-transport|content-security'` shows the security headers.
- [ ] Both `sudo systemctl is-enabled ecram-execs` and `postgresql` say `enabled` (they survive a reboot): reboot once and re-check.

## 14. Day-to-day

Deploy an update (as `ecram`, in `/srv/ecram-execs`):

```bash
./scripts/deploy.sh                       # pull, install if needed, build aside, swap in, restart, check
APPLY_MIGRATIONS=1 ./scripts/deploy.sh    # same, and apply them (read the list first)
./scripts/deploy.sh --rollback            # put the previous build back
```

The deploy never builds over the site that is running. The new version is built into `.next-build` while the site keeps serving
from `.next`; only after the build succeeds are the folders swapped (`.next-previous` keeps the old one) and the service restarted.
Then it checks the site is healthy: the service is running, the home page answers, and every script and stylesheet it links to can
be fetched. Outcomes:

- **The build fails:** nothing has changed, the site is still on the previous version, and the script says so.
- **The new version does not come up healthy:** the script puts the previous build back and restarts it (the bad build is kept in
  `.next-failed` for a look). The checkout stays on the new commit and migrations are not undone: fix the problem and deploy again.
- **Something is wrong later:** `./scripts/deploy.sh --rollback` swaps the previous build back in.

Dependencies are only reinstalled when `package.json` or `package-lock.json` changed (`FORCE_INSTALL=1` to force it), because `npm ci`
empties `node_modules`, which the running site reads from. The script stops before building if less than 1.5 GB of disk is free.
`bash scripts/test-deploy.sh` checks the swap and rollback logic with stand-ins, without a server.

Roll back code and data by hand only if the script itself cannot be used: `git checkout <previous-commit>`, build, `sudo systemctl restart ecram-execs`.
Migrations are additive and are not undone by rolling back code.

Useful: `journalctl -u ecram-execs --since '1 hour ago'`, `sudo systemctl restart ecram-execs`, `sudo nginx -t`,
`df -h`, `free -m`, `sudo -u postgres psql ecram`.

## 15. Things this setup no longer does for you (Vercel did)

- **Backups, patching and uptime are now yours.** Unattended security updates (§1) and the nightly dump (§10) cover the basics; add an uptime monitor (e.g. UptimeRobot on the homepage) so you hear about an outage first.
- **No automatic deploys.** Pushing to GitHub doesn't update the server; run the deploy script (or add a GitHub Action later).
- **No preview deployments** and no CDN: static assets are served by this one server. The `/assets/*` cache headers are set by the app; if traffic grows, put Cloudflare in front.
- **Only one server** — a reboot or `next build` memory spike means brief downtime. The deploy script restarts quickly, but it is not zero-downtime.
