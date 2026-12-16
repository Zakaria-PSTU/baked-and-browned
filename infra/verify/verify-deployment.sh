#!/bin/bash
# Local deployment-equivalent check: PostgreSQL with the least-privilege roles, the API under the
# `prod` profile (cash on delivery only, SMS disabled) and the repository's Caddyfile, on an isolated
# Docker network, then a backup and restore drill. Synthetic data only; secrets are generated inside
# the containers or in a temporary directory and vanish with them. Removes only what it creates.
# It is not staging acceptance: no real domain, certificate, CDN or device is involved.
#
# Usage: infra/verify/verify-deployment.sh <backend-jar> <web-dist-browser-directory>
# Needs Docker, curl and openssl on the host. BB_HOOK, if set, names a script run while the stack is
# up (for a browser check); it gets BB_URL, BB_PHONE and BB_PASSWORD (synthetic). BB_CADDYFILE checks
# another proxy configuration instead, to prove the checks fail on a broken one. Needs Node too.
set -u
export MSYS_NO_PATHCONV=1
# The null device as curl sees it: with path conversion off, a Windows curl does not know /dev/null.
if command -v cygpath >/dev/null; then NUL=NUL; else NUL=/dev/null; fi

[ $# -eq 2 ] && [ -f "$1" ] && [ -f "$2/index.html" ] || { echo "usage: $0 <backend-jar> <web-dist-browser-directory>" >&2; exit 2; }
native() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else echo "$1"; fi; }
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
JAR=$(native "$(cd "$(dirname "$1")" && pwd)/$(basename "$1")")
WEB_DIR=$2
WEB=$(native "$(cd "$2" && pwd)")
REPO=$(native "$ROOT")
CADDYFILE=$(native "${BB_CADDYFILE:-$ROOT/infra/proxy/Caddyfile}")
command -v node >/dev/null || { echo "node is required for the CSP check" >&2; exit 2; }

P=bb-cp4-verify
LABEL=bb.checkpoint=cp4-verify
DB=$P-db APP=$P-app PROXY=$P-proxy OTHER=$P-client NET=$P-net EDGE=$P-edge
for n in $DB $APP $PROXY $OTHER; do
    docker inspect "$n" >/dev/null 2>&1 && { echo "$n already exists; remove it first" >&2; exit 1; }
done

T=$(mktemp -d)
cleanup() {
    docker rm -f $OTHER $PROXY $APP $DB >/dev/null 2>&1
    docker network rm $NET $EDGE >/dev/null 2>&1
    rm -rf "$T"
}
trap cleanup EXIT

FAILED=0
PASSED=0
check() { # check <description> <command...>
    local what=$1
    shift
    if "$@"; then
        echo "PASS  $what"
        PASSED=$((PASSED + 1))
    else
        echo "FAIL  $what"
        FAILED=$((FAILED + 1))
    fi
}
has() { grep -qiE -- "$2" <<<"$1"; }
lacks() { ! grep -qiE -- "$2" <<<"$1"; }
is() { [ "$1" = "$2" ]; }
die() { echo "SETUP FAILED: $1" >&2; exit 1; }

echo "== database and roles"
docker network create --internal --label $LABEL $NET >/dev/null || die network
docker network create --label $LABEL $EDGE >/dev/null || die network
POSTGRES_PASSWORD=$(openssl rand -hex 24) && export POSTGRES_PASSWORD
docker run -d --name $DB --label $LABEL --network $NET --tmpfs /var/lib/postgresql/data \
    -e POSTGRES_DB=bb -e POSTGRES_PASSWORD postgres:17.12-alpine >/dev/null || die database
unset POSTGRES_PASSWORD
for _ in $(seq 1 60); do docker exec $DB pg_isready -q -h 127.0.0.1 -d bb && break; sleep 1; done
docker exec $DB mkdir -p /opt/bb
docker cp "$REPO/infra/db/roles.sql" $DB:/opt/bb/roles.sql || die "copy roles.sql"
docker exec $DB psql -q -U postgres -d bb -v ON_ERROR_STOP=1 -v db=bb -f /opt/bb/roles.sql >/dev/null || die roles.sql
OWNER_PW=$(openssl rand -hex 24)
APP_PW=$(openssl rand -hex 24)
printf "ALTER ROLE bb_owner PASSWORD '%s';\nALTER ROLE bb_app PASSWORD '%s';\n" "$OWNER_PW" "$APP_PW" |
    docker exec -i $DB psql -q -U postgres -d bb -v ON_ERROR_STOP=1 || die passwords

echo "== API (prod profile)"
docker run -d --name $APP --label $LABEL --network $NET --user 10001:10001 \
    --tmpfs /run/bb:rw,mode=0700,uid=10001,gid=10001 --tmpfs /tmp:rw,mode=1777 \
    -v "$JAR:/app/backend.jar:ro" eclipse-temurin:25-jdk sleep infinity >/dev/null || die app
into_app() { docker exec -i $APP sh -c "umask 077; cat > $1"; }
printf %s "$OWNER_PW" | into_app /run/bb/owner_pw
printf %s "$APP_PW" | into_app /run/bb/app_pw
docker exec $APP sh -c 'umask 077
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out /run/bb/jwt.pem 2>/dev/null &&
{ echo active=v1; echo "key.v1=$(openssl rand -base64 32)"; } > /run/bb/keyring &&
openssl rand -hex 12 | sed "s/\$/-Aa1!/" > /run/bb/admin_pw &&
mkdir -p /tmp/proofs' || die secrets
into_app /run/bb/env.sh <<EOF
export SPRING_PROFILES_ACTIVE=prod
export SPRING_DATASOURCE_URL=jdbc:postgresql://$DB:5432/bb
export SPRING_DATASOURCE_USERNAME=bb_app
export SPRING_DATASOURCE_PASSWORD="\$(cat /run/bb/app_pw)"
export SPRING_FLYWAY_USER=bb_owner
export SPRING_FLYWAY_PASSWORD="\$(cat /run/bb/owner_pw)"
export APP_SECURITY_JWT_PRIVATE_KEY="\$(cat /run/bb/jwt.pem)"
export APP_SECURITY_ALLOWED_ORIGINS=https://bb.test:9443
export APP_SECURITY_MFA_KEYRING_FILE=/run/bb/keyring
export APP_PAYMENTS_ONLINE_RETURN_URL='https://bb.test/orders/{orderId}/payment'
export APP_PAYMENTS_ONLINE_API_BASE_URL=https://bb.test
export APP_PAYMENTS_PROOF_STORAGE_DIRECTORY=/tmp/proofs
export APP_NOTIFICATIONS_SMS_MODE=disabled
EOF
start_api() { # start_api [legacy accept-until]
    docker exec -d -e APP_SECURITY_LEGACYCOOKIE_ACCEPTUNTIL="${1:-}" $APP sh -c \
        '. /run/bb/env.sh; echo $$ > /tmp/api.pid; exec java -jar /app/backend.jar > /tmp/api.log 2>&1'
    for _ in $(seq 1 90); do
        docker exec $APP grep -q "Started BakedAndBrownedApplication" /tmp/api.log 2>/dev/null && return 0
        docker exec $APP grep -q "APPLICATION FAILED TO START\|Application run failed" /tmp/api.log 2>/dev/null && break
        sleep 2
    done
    docker exec $APP tail -40 /tmp/api.log
    return 1
}
stop_api() {
    docker exec $APP sh -c 'kill $(cat /tmp/api.pid); for i in $(seq 1 60); do [ -d /proc/$(cat /tmp/api.pid) ] || exit 0; grep -q "State:.*Z" /proc/$(cat /tmp/api.pid)/status && exit 0; sleep 1; done; exit 1'
    docker exec $APP rm -f /tmp/api.log
}

# ADR-0030: an unsafe production configuration refuses to start before it touches the database.
refusal=$(docker exec $APP sh -c '. /run/bb/env.sh; APP_SECURITY_ALLOWED_ORIGINS=http://localhost:4200 timeout 120 java -jar /app/backend.jar 2>&1')
check "prod refuses a localhost http origin" has "$refusal" "APP_SECURITY_ALLOWED_ORIGINS"
tables=$(docker exec $DB psql -tAX -U postgres -d bb -c "select count(*) from information_schema.tables where table_schema='public'")
check "  ... and left the database empty" is "$tables" 0

start_api || die "API did not start"
echo "API started (Flyway as bb_owner, application as bb_app)"
ddl=$(printf 'CREATE TABLE must_fail (id int);\n' | docker exec -i -e PGPASSWORD="$APP_PW" $DB psql -h 127.0.0.1 -U bb_app -d bb 2>&1)
check "runtime role cannot create tables" has "$ddl" "permission denied"
drop=$(printf 'DELETE FROM flyway_schema_history WHERE false; TRUNCATE users;\n' | docker exec -i -e PGPASSWORD="$APP_PW" $DB psql -h 127.0.0.1 -U bb_app -d bb 2>&1)
check "runtime role cannot truncate" has "$drop" "permission denied"

# The first administrator, through the same roles (bootstrap needs no one-time code).
admin=$(docker exec $APP sh -c '. /run/bb/env.sh
ADMIN_FULL_NAME="Synthetic Admin" ADMIN_PHONE=+8801712345678 ADMIN_EMAIL=admin@example.invalid ADMIN_PASSWORD_FILE=/run/bb/admin_pw \
timeout 120 java -jar /app/backend.jar --spring.profiles.active=provision-admin >/tmp/provision.log 2>&1; echo $?')
check "first administrator provisioned under the runtime role" is "$admin" 0
[ "$admin" = 0 ] || docker exec $APP tail -20 /tmp/provision.log

# docs/operations.md: roles.sql runs again after the first start, when the tables exist.
docker cp "$REPO/infra/db/verify-roles.sql" $DB:/opt/bb/verify-roles.sql || die "copy verify-roles.sql"
roles_check() { docker exec $DB psql -X -q -t -A -U postgres -d "$1" -f /opt/bb/verify-roles.sql 2>&1; }
check "verify-roles.sql notices that the second run is missing" has "$(roles_check bb)" 'bb_app can write flyway_schema_history'
for run in second third; do
    docker exec $DB psql -q -U postgres -d bb -v ON_ERROR_STOP=1 -v db=bb -f /opt/bb/roles.sql >/dev/null || die "roles.sql $run run"
    check "after the $run run of roles.sql the roles check passes" has "$(roles_check bb)" '^roles check passed$'
done
# What a later migration needs: write the history, create a table, and have the application get its rows.
migration="BEGIN; UPDATE flyway_schema_history SET success = success WHERE false; CREATE TABLE bb_probe (id int);
SELECT has_table_privilege('bb_app', 'bb_probe', 'SELECT') AND has_table_privilege('bb_app', 'bb_probe', 'DELETE'); ROLLBACK;"
migrated=$(printf '%s\n' "$migration" | docker exec -i -e PGPASSWORD="$OWNER_PW" $DB psql -X -q -tA -v ON_ERROR_STOP=1 -h 127.0.0.1 -U bb_owner -d bb 2>&1)
check "a later migration keeps its rights and grants the application its rows" is "$migrated" t
as_app() { printf '%s\n' "$2" | docker exec -i -e PGPASSWORD="$APP_PW" $DB psql -tAX -h 127.0.0.1 -U bb_app -d "$1" 2>&1; }
check "runtime role can read the migration history" has "$(as_app bb 'select count(*) > 0 from flyway_schema_history;')" '^t$'
check "runtime role cannot rewrite it" has "$(as_app bb 'delete from flyway_schema_history where false;')" 'permission denied'
check "runtime role cannot rewrite the audit trail" has "$(as_app bb 'delete from audit_events where false;')" 'permission denied'
check "runtime role can still append to the audit trail" has "$(as_app bb "select has_table_privilege('audit_events', 'INSERT');")" '^t$'

echo "== proxy"
mkdir "$T/tls.d"
echo 'tls internal' >"$T/tls.d/internal.caddy"
docker create --name $PROXY --label $LABEL --network $EDGE -p 127.0.0.1:9443:443 -p 127.0.0.1:9080:80 \
    -e BB_SITE_ADDRESS=bb.test -e BB_API_UPSTREAM=$APP:8080 -e BB_WEB_ROOT=/srv \
    -v "$CADDYFILE:/etc/caddy/Caddyfile:ro" -v "$(native "$T/tls.d"):/etc/caddy/tls.d:ro" \
    -v "$WEB:/srv:ro" caddy:2.10.2-alpine >/dev/null || die proxy
docker network connect $NET $PROXY
docker start $PROXY >/dev/null || die "proxy start"
CA=/data/caddy/pki/authorities/local/root.crt
for _ in $(seq 1 30); do docker exec $PROXY test -f $CA 2>/dev/null && break; sleep 1; done
docker exec $PROXY cat $CA >"$T/root.crt" || die "no proxy CA"
CAFILE=$(native "$T/root.crt")

B=https://bb.test:9443
c() { curl -sS --ssl-no-revoke --cacert "$CAFILE" --resolve bb.test:9443:127.0.0.1 "$@"; }
head_of() { c -o "$NUL" -D - "$@" | tr -d '\r'; }
status() { c -o "$NUL" -w '%{http_code}' "$@"; }
for _ in $(seq 1 30); do [ "$(status $B/ 2>/dev/null)" = 200 ] && break; sleep 1; done

echo "== static files and caching"
main=$(basename "$(ls "$2"/main-*.js | head -1)")
h=$(head_of $B/)
check "index.html: 200, revalidated" has "$h" '^cache-control: no-cache$'
check "index.html: HSTS" has "$h" '^strict-transport-security: max-age=86400'
check "index.html: nosniff, frame and referrer policy" has "$h" '^x-content-type-options: nosniff'
check "no Server header" lacks "$h" '^server:'
check "SPA fallback serves index.html for /menu" is "$(c $B/menu | sha256sum)" "$(c $B/index.html | sha256sum)"
check "SPA fallback is revalidated" has "$(head_of $B/menu)" '^cache-control: no-cache$'
h=$(head_of $B/$main)
check "hashed script: immutable for a year" has "$h" '^cache-control: public, max-age=31536000, immutable'
h=$(head_of $B/main-AAAAAAAA.js)
check "missing hashed script: 404" has "$h" '^HTTP/[0-9.]+ 404'
check "missing hashed script: never cached as immutable" lacks "$h" 'immutable'
policy=$(grep -i '^content-security-policy:' <<<"$(head_of $B/menu)")
check "documents carry a Content-Security-Policy" has "$policy" "script-src 'self'"
check "  ... that fits this build's inline scripts" node "$(native "$ROOT/infra/verify/check-csp.mjs")" "$CADDYFILE" "$WEB/index.html"
check "plain HTTP is redirected" has "$(curl -sS -o "$NUL" -D - --resolve bb.test:9080:127.0.0.1 http://bb.test:9080/menu | tr -d '\r')" '^location: https://bb.test'

echo "== API through the proxy"
h=$(head_of $B/api/v1/categories)
check "public API: 200" has "$h" '^HTTP/[0-9.]+ 200'
check "public API: no-store" has "$h" '^cache-control:.*no-store'
# A browser obeys the first HSTS header only: a second one from the API would be a silent surprise.
check "public API: one HSTS header, the proxy's" is "$(grep -ci '^strict-transport-security:' <<<"$h")/$(grep -i '^strict-transport-security:' <<<"$h" | tr 'A-Z' 'a-z')" "1/strict-transport-security: max-age=86400"
h=$(head_of $B/api/v1/auth/me)
check "unauthenticated API: 401, no-store" has "$h" '^cache-control:.*no-store'
check "health is forwarded and UP" has "$(c $B/actuator/health)" '"status":"UP"'
check "other actuator paths are not" is "$(status $B/actuator/env)" 404
# Paths the proxy and the API might read differently must not reach the actuator or anything else.
for path in '/actuator/health/..;/env' '/actuator/health/%2e%2e/env' '/api/..;/actuator/env' '/api/%2e%2e/actuator/env'; do
    check "no way round through $path" has "$(status --path-as-is "$B$path")" '^(400|401|403|404)$'
done
echo "== sessions"
JAR_FILE=$(native "$T/cookies")
ORIGIN='Origin: https://bb.test:9443'
docker exec $APP sh -c 'umask 077; openssl rand -hex 12 | sed "s/\$/-Aa1!/" > /run/bb/customer_pw'
PASSWORD=$(docker exec $APP cat /run/bb/customer_pw)
printf '{"fullName":"Synthetic Customer","phone":"+8801812345678","password":"%s"}' "$PASSWORD" >"$T/register.json"
printf '{"identifier":"+8801812345678","password":"%s"}' "$PASSWORD" >"$T/login.json"
reg=$(status -H "$ORIGIN" -H 'Content-Type: application/json' --data-binary "@$(native "$T/register.json")" $B/api/v1/auth/register)
check "registration succeeds" has "$reg" '^20[01]$'
h=$(c -D - -o "$(native "$T/login.out")" -c "$JAR_FILE" -H "$ORIGIN" -H 'Content-Type: application/json' --data-binary "@$(native "$T/login.json")" $B/api/v1/auth/login | tr -d '\r')
refresh_cookie=$(grep -iE '^set-cookie: bb_rt_' <<<"$h")
check "refresh cookie: Secure, HttpOnly, SameSite=Strict, auth path" has "$refresh_cookie" 'Path=/api/v1/auth;.*Secure; HttpOnly; SameSite=Strict'
TOKEN=$(sed -E 's/^[^=]+=([^;]+);.*/\1/' <<<"$refresh_cookie")
CSRF=$(grep -iE '^set-cookie: XSRF-TOKEN=' <<<"$h" | sed -E 's/^[^=]+=([^;]+);.*/\1/')

ACCESS=$(sed -E 's/.*"accessToken":"([^"]+)".*/\1/' "$T/login.out")
methods=$(c -w ' HTTP %{http_code}' -H "Authorization: Bearer $ACCESS" $B/api/v1/payments/methods)
echo "      payment methods: $methods"
check "payment methods: answered" has "$methods" ' HTTP 200$'
check "cash on delivery is offered" has "$methods" '"COD"'
check "no online or manual method" lacks "$methods" 'ONLINE|MANUAL|SSLCOMMERZ|BKASH|NAGAD|ROCKET|BANK'

if [ -n "${BB_HOOK:-}" ]; then
    echo "== hook"
    check "hook passed" env BB_URL=$B BB_PHONE=+8801812345678 BB_PASSWORD="$PASSWORD" bash "$BB_HOOK"
fi

echo "== oversized requests"
filler() { head -c "$1" /dev/zero | tr '\0' 'a'; }
bootstrap() { status -X POST -H "$ORIGIN" -H "Cookie: junk=$(filler "$1")" $B/api/v1/auth/csrf; }
check "5,000-byte Cookie header passes to the API" is "$(bootstrap 5000)" 204
big=$(c -D - -X POST -H "$ORIGIN" -H "Cookie: junk=$(filler 9000)" $B/api/v1/auth/csrf | tr -d '\r')
check "9,000-byte Cookie header: 431" has "$big" '^HTTP/[0-9.]+ 431'
check "  ... as a named, uncached problem" has "$big" 'REQUEST_HEADERS_TOO_LARGE'
check "  ... no-store" has "$big" '^cache-control: no-store'
filler 2000000 >"$T/2mb"
filler 7000000 >"$T/7mb"
check "2 MB JSON body: 413" is "$(status -H "$ORIGIN" -H 'Content-Type: application/json' --data-binary "@$(native "$T/2mb")" $B/api/v1/auth/login)" 413
check "2 MB upload reaches the API (not 413)" has "$(status -F "proof=@$(native "$T/2mb")" $B/api/v1/categories)" '^4(01|03|05)$'
check "7 MB upload: 413" is "$(status -F "proof=@$(native "$T/7mb")" $B/api/v1/categories)" 413

echo "== legacy-cookie cutover"
legacy_logout() { status -X POST -H "$ORIGIN" -H "X-CSRF-Token: $CSRF" -H "Cookie: refresh_token=$TOKEN; XSRF-TOKEN=$CSRF" $B/api/v1/auth/logout; }
check "accept-until unset: a legacy cookie ends nothing (401)" is "$(legacy_logout)" 401
stop_api || die "API did not stop"
start_api "$(date -u -d '+30 days' +%Y-%m-%dT%H:%M:%SZ)" || die "API did not restart"
for _ in $(seq 1 30); do [ "$(status $B/actuator/health)" = 200 ] && break; sleep 1; done
check "accept-until in the future: the variable binds and the legacy cookie can sign out (204)" is "$(legacy_logout)" 204

echo "== trusted-proxy boundary and shared-address throttling"
limited=0
for i in $(seq 1 75); do
    code=$(status -X POST -H "$ORIGIN" -H "X-Forwarded-For: 203.0.113.$i" $B/api/v1/auth/csrf)
    [ "$code" = 429 ] && limited=$((limited + 1))
done
echo "      75 requests from one address, each claiming another: $limited refused with 429"
check "spoofed X-Forwarded-For opens no new rate-limit bucket" test "$limited" -gt 0
docker run -d --name $OTHER --label $LABEL --network $EDGE --entrypoint sleep caddy:2.10.2-alpine 600 >/dev/null || die client
PROXY_IP=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$EDGE\").IPAddress}}" $PROXY)
docker exec $OTHER sh -c "echo '$PROXY_IP bb.test' >> /etc/hosts"
other=$(docker exec $OTHER wget -S -q -O /dev/null --no-check-certificate --header "$ORIGIN" --post-data='' https://bb.test/api/v1/auth/csrf 2>&1)
check "a second real client address has its own bucket (204)" has "$other" 'HTTP/[0-9.]+ 204'

echo "== logs and failure responses"
c -o "$NUL" -H 'Authorization: Bearer LOGPROBE-BEARER' -H 'Cookie: bb_probe=LOGPROBE-COOKIE' -H 'X-Session-Id: LOGPROBE-SESSION' "$B/api/v1/categories?q=LOGPROBE-QUERY"
stop_api || die "API did not stop"
h=$(c -D - -H 'Authorization: Bearer LOGPROBE-BEARER' -H 'Cookie: bb_probe=LOGPROBE-COOKIE' "$B/api/v1/categories?q=LOGPROBE-QUERY" | tr -d '\r')
check "API down: 502" has "$h" '^HTTP/[0-9.]+ 502'
check "API down: generic uncached problem" has "$h" '^cache-control: no-store'
check "API down: no internal address in the answer" lacks "$h" "$APP|8080|dial tcp"
logs=$(docker logs $PROXY 2>&1)
check "proxy logged the failure" has "$logs" 'dial tcp|connection refused|no such host'
check "proxy logs hold no header value or query" lacks "$logs" "LOGPROBE|$TOKEN|$CSRF"

echo "== backup and restore drill"
docker exec -i $DB psql -q -U postgres -d bb -v ON_ERROR_STOP=1 >/dev/null <<'SQL' || die seed
INSERT INTO delivery_slots (id, start_at, end_at, capacity_units)
VALUES ('00000000-0000-4000-8000-000000000001', now() + interval '2 days', now() + interval '2 days 2 hours', 10);
INSERT INTO orders (id, order_number, user_id, delivery_slot_id, delivery_zone_id, customer_name, customer_phone,
    delivery_address, delivery_area, subtotal, delivery_fee, total_amount, payment_method, idempotency_key,
    cancellation_deadline, request_hash)
SELECT '00000000-0000-4000-8000-000000000002', 'BB-SYNTHETIC-1', u.id, '00000000-0000-4000-8000-000000000001', z.id,
    'Synthetic Customer', '+8801812345678', 'Synthetic address', 'Synthetic area', 100, 0, 100, 'COD',
    gen_random_uuid(), now() + interval '1 day', repeat('a', 64)
FROM users u, delivery_zones z WHERE u.role = 'CUSTOMER' LIMIT 1;
INSERT INTO payments (id, order_id, method, amount)
VALUES ('00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000002', 'COD', 100);
INSERT INTO manual_payment_submissions (payment_id, submitted_by, provider, transaction_reference,
    proof_storage_key, proof_content_type, proof_size_bytes, proof_sha256)
SELECT '00000000-0000-4000-8000-000000000003', u.id, 'BKASH', 'SYNTHETIC-1', 'synthetic-proof.pdf',
    'application/pdf', 16, encode(digest('synthetic proof' || chr(10), 'sha256'), 'hex')
FROM users u WHERE u.role = 'CUSTOMER' LIMIT 1;
INSERT INTO refresh_tokens (user_id, token_hash, expires_at, family_id, family_expires_at)
SELECT u.id, repeat('b', 64), now() + interval '1 day', gen_random_uuid(), now() + interval '1 day'
FROM users u WHERE u.role = 'CUSTOMER' LIMIT 1;
SQL
docker cp "$REPO/infra/backup/after-restore.sql" $DB:/opt/bb/after-restore.sql
docker cp "$REPO/infra/backup/backup.sh" $DB:/opt/bb/backup.sh
docker cp "$REPO/infra/backup/restore-verify.sh" $DB:/opt/bb/restore-verify.sh
docker exec $DB sh -c 'mkdir -p /tmp/proofs /tmp/backups /tmp/restored &&
    echo "synthetic proof" > /tmp/proofs/synthetic-proof.pdf && echo partial > /tmp/proofs/upload-1.tmp'
pg() { docker exec -e PGUSER=postgres -e PGDATABASE="$1" $DB "${@:2}"; }
backup=$(pg bb sh /opt/bb/backup.sh /tmp/backups /tmp/proofs) || die backup
check "backup written" test -n "$backup"
check "unfinished uploads are left out" lacks "$(docker exec $DB tar -tf $backup/proofs.tar)" 'upload-'
pg postgres createdb bb_restore
restore=$(pg bb_restore sh /opt/bb/restore-verify.sh $backup /tmp/restored 2>&1)
echo "$restore" | sed 's/^/      /' | grep -E 'migrations|proofs|verified|users|orders|refus'
check "restore into an empty database verifies" has "$restore" '^restore verified'
check "  ... including the proof named by a row" has "$restore" 'payment proofs verified: 1'
counts="select (select count(*) from users) || '/' || (select count(*) from orders) || '/' || (select count(*) from audit_events)"
check "  ... row counts equal the source" is "$(pg bb psql -tAXc "$counts")" "$(pg bb_restore psql -tAXc "$counts")"
again=$(pg bb_restore sh /opt/bb/restore-verify.sh $backup /tmp/restored 2>&1)
check "restore refuses a database that is not empty" has "$again" 'refused'
docker exec $DB sh -c "cp -r $backup /tmp/bad && echo x >> /tmp/bad/database.dump && mkdir /tmp/restored2"
pg postgres createdb bb_restore2
bad=$(pg bb_restore2 sh /opt/bb/restore-verify.sh /tmp/bad /tmp/restored2 2>&1)
check "restore refuses a damaged backup" lacks "$bad" '^restore verified'
# Each case restores into its own empty database, so only the intended fault can refuse it.
refused_copy() { # refused_copy <name> <shell command run inside a copy of the backup>
    docker exec $DB sh -c "cp -r $backup /tmp/$1 && cd /tmp/$1 && $2 && mkdir /tmp/$1-restored" || return 1
    pg postgres createdb "bb_$1" || return 1
    lacks "$(pg "bb_$1" sh /opt/bb/restore-verify.sh /tmp/$1 /tmp/$1-restored 2>&1)" '^restore verified'
}
check "restore refuses checksums that leave a file out" refused_copy short "sed -i /proofs.tar/d SHA256SUMS && echo x >> proofs.tar"
check "restore refuses a proof that differs from its row" refused_copy swapped \
    "mkdir x && tar -xf proofs.tar -C x && echo altered > x/synthetic-proof.pdf && tar -C x -cf proofs.tar . && rm -r x && sha256sum database.dump proofs.tar > SHA256SUMS"
check "verify-roles.sql rejects a restored copy before roles.sql" has "$(roles_check bb_restore)" 'not owned by bb_owner'
# Roles re-applied to the restored copy give the runtime role its rights back, and no more.
docker exec $DB psql -q -U postgres -d bb_restore -v ON_ERROR_STOP=1 -v db=bb_restore -f /opt/bb/roles.sql >/dev/null
regrant=$(printf 'SELECT count(*) > 0 FROM users;\n' | docker exec -i -e PGPASSWORD="$APP_PW" $DB psql -tAX -h 127.0.0.1 -U bb_app -d bb_restore 2>&1)
check "roles.sql restores the runtime role's access" is "$regrant" t
# The next release's migrations run as bb_owner, so it must own what was restored.
change='BEGIN; ALTER TABLE users ADD COLUMN bb_probe int; ALTER TYPE user_role ADD VALUE $q$PROBE$q$; ROLLBACK;'
change=${change//\$q\$/\'}
migrate=$(printf '%s\n' "$change" | docker exec -i -e PGPASSWORD="$OWNER_PW" $DB psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -U bb_owner -d bb_restore 2>&1)
check "the owner role can still migrate the restored database" lacks "$migrate" 'ERROR'
check "the restored database passes the roles check" has "$(roles_check bb_restore)" '^roles check passed$'
live="select count(*) from refresh_tokens where revoked_at is null"
before=$(pg bb_restore psql -tAXc "$live")
docker exec $DB psql -q -U postgres -d bb_restore -v ON_ERROR_STOP=1 -f /opt/bb/after-restore.sql >/dev/null
check "the restored copy brought a live session back" test "$before" -gt 0
check "after-restore.sql ends every session" is "$(pg bb_restore psql -tAXc "$live")" 0

echo
echo "passed: $PASSED  failed: $FAILED"
[ "$FAILED" = 0 ]
