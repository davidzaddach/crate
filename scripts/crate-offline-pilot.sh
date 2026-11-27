#!/bin/zsh
set -eu
umask 077

repo_dir=${0:A:h:h}
tls_dir="${CRATE_PILOT_TLS_DIR:-$HOME/Library/Application Support/Crate Offline Pilot}"
host="$(scutil --get LocalHostName).local"
mkdir -p "$tls_dir"
tls_dir=${tls_dir:A}

if [[ ! -s "$tls_dir/server.pem" || ! -s "$tls_dir/server.key" ]]; then
  cd "$tls_dir"
  openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 365 \
    -subj "/CN=Crate Offline Pilot" -keyout ca.key -out ca.pem \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
    -addext "keyUsage=critical,keyCertSign,cRLSign"
  openssl req -new -newkey rsa:2048 -nodes -sha256 \
    -subj "/CN=$host" -keyout server.key -out server.csr
  openssl x509 -req -in server.csr -CA ca.pem -CAkey ca.key -CAcreateserial \
    -days 90 -sha256 -out server.pem -extfile <(
      printf 'subjectAltName=DNS:%s\nextendedKeyUsage=serverAuth\nkeyUsage=digitalSignature,keyEncipherment\n' "$host"
    )
  openssl x509 -in ca.pem -outform DER -out Crate-Offline-Pilot.cer
  # This CA is only used to sign this pilot server certificate.
  rm -- ca.key server.csr ca.srl
fi

print -r -- "iPhone-Zertifikat: $tls_dir/Crate-Offline-Pilot.cer"
print -r -- "Crate-Adresse: https://$host:49321/"
if [[ "${1:-}" == "--prepare" ]]; then exit 0; fi

export CRATE_MOBILE_HOST="$host"
export CRATE_MOBILE_TLS_CERT="$tls_dir/server.pem"
export CRATE_MOBILE_TLS_KEY="$tls_dir/server.key"
cd "$repo_dir"
exec .venv/bin/python -m crate.cli gui
