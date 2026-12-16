#!/bin/sh
# Backup of the database and the payment proofs together (docs/operations.md, "Backup and restore").
#
# Usage: backup.sh <backup-root> <proof-directory>
# Connection: the libpq environment (PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSFILE).
#
# The MFA keyring and the JWT key are NOT included, on purpose: back them up separately from the
# database, or one stolen backup would hold both the encrypted TOTP secrets and their key.
set -eu
umask 077

[ $# -eq 2 ] || { echo "usage: $0 <backup-root> <proof-directory>" >&2; exit 2; }
root=$1
proofs=$2
[ -d "$proofs" ] || { echo "proof directory does not exist: $proofs" >&2; exit 1; }

out=$root/$(date -u +%Y%m%dT%H%M%SZ)
[ ! -e "$out" ] && [ ! -e "$out.partial" ] || { echo "backup already exists: $out" >&2; exit 1; }
mkdir -p "$out.partial"

# Database first, files second: a proof file is written before the row that names it commits, so
# the file copy holds everything the database copy refers to.
pg_dump --format=custom --no-owner --no-privileges --file="$out.partial/database.dump"
pg_restore --list "$out.partial/database.dump" >/dev/null
tar -C "$proofs" --exclude='upload-*.tmp' -cf "$out.partial/proofs.tar" .
(cd "$out.partial" && sha256sum database.dump proofs.tar >SHA256SUMS)

# Only a complete backup gets the final name.
mv "$out.partial" "$out"
echo "$out"
