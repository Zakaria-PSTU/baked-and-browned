#!/bin/sh
# Restores a backup into an EMPTY database and an EMPTY directory, then checks the result
# (docs/operations.md, "Backup and restore"). It never overwrites: a non-empty target is refused.
#
# Usage: restore-verify.sh <backup-directory> <empty-proof-directory>
# Connection: the libpq environment; PGDATABASE names an existing, empty database.
set -eu
umask 077

[ $# -eq 2 ] || { echo "usage: $0 <backup-directory> <empty-proof-directory>" >&2; exit 2; }
backup=$1
proofs=$2
[ -n "${PGDATABASE:-}" ] || { echo "PGDATABASE is not set" >&2; exit 2; }

# A list that leaves a file out would let that file pass unchecked.
for file in database.dump proofs.tar; do
    grep -q "^[0-9a-f]\{64\} [ *]$file\$" "$backup/SHA256SUMS" || { echo "refused: no checksum for $file" >&2; exit 1; }
done
(cd "$backup" && sha256sum -c SHA256SUMS)

query() { psql -X -q -t -A -v ON_ERROR_STOP=1 "$@"; }

tables=$(query -c "select count(*) from information_schema.tables where table_schema not in ('pg_catalog', 'information_schema')")
[ "$tables" = 0 ] || { echo "refused: database $PGDATABASE is not empty ($tables tables)" >&2; exit 1; }
[ -d "$proofs" ] && [ -z "$(ls -A "$proofs")" ] || { echo "refused: not an empty directory: $proofs" >&2; exit 1; }

pg_restore --no-owner --no-privileges --exit-on-error --single-transaction --dbname="$PGDATABASE" "$backup/database.dump"
tar -C "$proofs" -xf "$backup/proofs.tar"

failed=$(query -c "select count(*) from flyway_schema_history where not success")
[ "$failed" = 0 ] || { echo "restored schema has $failed failed migrations" >&2; exit 1; }
echo "migrations applied: $(query -c "select count(*) from flyway_schema_history where success")"

echo "rows per table (compare with the source):"
query -F ' ' -c "select table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', table_name), false, true, '')))[1]::text from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1"

# Every proof a row names must be there, with the recorded content.
named=$(query -F ' ' -c "select proof_sha256, proof_storage_key from manual_payment_submissions where proof_storage_key is not null")
checked=0
if [ -n "$named" ]; then
    checked=$(printf '%s\n' "$named" | wc -l | tr -d ' ')
    printf '%s\n' "$named" | while read -r sha key; do
        echo "$sha  $proofs/$key" | sha256sum -c - >/dev/null 2>&1 || { echo "missing or altered proof: $key" >&2; exit 1; }
    done
fi
echo "payment proofs verified: $checked"
echo "restore verified"
