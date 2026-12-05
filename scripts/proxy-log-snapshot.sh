#!/usr/bin/env bash
# Keeps a small summary of the proxy's access log before a restart wipes it.
#
# The proxy writes its logs to Docker's own log, and Docker deletes that log
# when the container is recreated (every change to proxy/nginx/nginx.conf, and
# a few other deploys, do that). Questions that need a week of traffic ("did
# anything reach the server's IP without going through Cloudflare?", "did the
# rate limit refuse anyone?", "does every Cloudflare request carry the origin
# certificate?") were left with whatever happened since the last restart. This
# appends ONE line of counts to a file that survives deploys, so the answer can
# be added up from several snapshots.
#
#   ./scripts/proxy-log-snapshot.sh
#
# Called by deploy.sh before anything is recreated (`|| true`: it can never
# fail or delay a deploy). It can also be run by hand, or from cron:
#   5 3 * * * cd /home/ubuntu/product-editor && ./scripts/proxy-log-snapshot.sh >> ops-logs/snapshot.log 2>&1
#
# What a line holds: counts only. No client address, path, header or customer
# value is kept (the log has them, and personal data is not kept past
# retention: docs/DATA_LIFECYCLE.md). The window it covers is from the
# proxy's start (`proxy_started_at`) to `taken_at`, so two lines with the same
# `proxy_started_at` overlap: take the later one, never add them.
#
# Where: ops-logs/proxy-log-summary.jsonl (git-ignored; override with
# SNAPSHOT_FILE). A line is about 700 bytes, so nothing needs rotating.
#
# Test and offline use:
#   PROXY_LOG_FILE=<file>      read this saved log instead of Docker's
#   PROXY_CONTAINER=<name>     `docker logs <name>` instead of `docker compose logs proxy`
set -uo pipefail

cd "$(dirname "$0")/.."

OUT="${SNAPSHOT_FILE:-ops-logs/proxy-log-summary.jsonl}"
TAKEN_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
STARTED_AT="unknown"

TMP="$(mktemp "${TMPDIR:-/tmp}/proxy-log.XXXXXX")" || { echo "[snapshot] no temp file; skipped" >&2; exit 0; }
trap 'rm -f "$TMP"' EXIT

if [[ -n "${PROXY_LOG_FILE:-}" ]]; then
  cat "$PROXY_LOG_FILE" > "$TMP" 2>/dev/null || { echo "[snapshot] cannot read $PROXY_LOG_FILE; skipped" >&2; exit 0; }
elif [[ -n "${PROXY_CONTAINER:-}" ]]; then
  docker logs "$PROXY_CONTAINER" > "$TMP" 2>&1 || { echo "[snapshot] no log from $PROXY_CONTAINER; skipped" >&2; exit 0; }
  STARTED_AT="$(docker inspect -f '{{.State.StartedAt}}' "$PROXY_CONTAINER" 2>/dev/null || echo unknown)"
else
  PROXY_ID="$(docker compose ps -q proxy 2>/dev/null || true)"
  if [[ -z "$PROXY_ID" ]]; then
    echo "[snapshot] the proxy is not running; skipped" >&2
    exit 0
  fi
  docker compose logs --no-color proxy > "$TMP" 2>&1 || { echo "[snapshot] could not read the proxy log; skipped" >&2; exit 0; }
  STARTED_AT="$(docker inspect -f '{{.State.StartedAt}}' "$PROXY_ID" 2>/dev/null || echo unknown)"
fi

# One pass over the log. Access lines are JSON objects (json_analytics in
# nginx.conf) that Docker prefixes with "proxy-1  | "; fields are read by name,
# so a new field added later cannot move the old ones. portable awk only (the
# server has mawk, a Mac has BWK awk).
LINE="$(awk -v taken="$TAKEN_AT" -v started="$STARTED_AT" '
  function str(line, key,   m, s) {
    if (match(line, "\"" key "\":\"[^\"]*\"")) {
      s = substr(line, RSTART, RLENGTH)
      sub("^\"" key "\":\"", "", s); sub("\"$", "", s)
      return s
    }
    return "\001"
  }
  function num(line, key,   m, s) {
    if (match(line, "\"" key "\":[0-9]+")) {
      s = substr(line, RSTART, RLENGTH)
      sub("^\"" key "\":", "", s)
      return s + 0
    }
    return -1
  }
  function clean(s) { gsub(/[\\"]/, "", s); return s }
  index($0, "limiting requests") {
    if (index($0, "dry run")) dry++; else enforced++
  }
  index($0, "\"remote_addr\"") {
    n++
    t = str($0, "time_local")
    if (t != "\001") { if (first == "") first = t; last = t }
    ray = str($0, "cf_ray")
    host = str($0, "host")
    cert = str($0, "client_cert")
    st = num($0, "status")
    if (ray == "\001") { noray_field++ }
    else if (ray == "") {
      without++
      if (index(host, "printo.in")) without_printo++
      else if (host == "localhost" || host == "127.0.0.1") without_local++
      else without_other++
    } else with++
    if (cert != "\001") certs[clean(cert)]++
    if (st >= 200 && st < 300) s2++
    else if (st >= 300 && st < 400) s3++
    else if (st == 429) s429++
    else if (st >= 400 && st < 500) s4++
    else if (st >= 500) s5++
  }
  END {
    printf "{\"taken_at\":\"%s\",\"proxy_started_at\":\"%s\",\"first_seen\":\"%s\",\"last_seen\":\"%s\",", taken, clean(started), first, last
    printf "\"requests\":%d,\"with_cf_ray\":%d,\"without_cf_ray\":%d,", n, with, without
    printf "\"without_cf_ray_by_host\":{\"printo_in\":%d,\"localhost\":%d,\"other\":%d},", without_printo, without_local, without_other
    printf "\"no_cf_ray_field\":%d,", noray_field
    printf "\"client_cert\":{"
    sep = ""
    for (c in certs) { printf "%s\"%s\":%d", sep, (c == "" ? "empty" : c), certs[c]; sep = "," }
    printf "},"
    printf "\"status\":{\"2xx\":%d,\"3xx\":%d,\"4xx\":%d,\"429\":%d,\"5xx\":%d},", s2, s3, s4, s429, s5
    printf "\"nginx_limiter_refused\":%d,\"nginx_limiter_dry_run\":%d}\n", enforced, dry
  }
' "$TMP")"

if [[ -z "$LINE" ]]; then
  echo "[snapshot] nothing to write" >&2
  exit 0
fi

mkdir -p "$(dirname "$OUT")" 2>/dev/null || { echo "[snapshot] cannot create $(dirname "$OUT"); skipped" >&2; exit 0; }
if printf '%s\n' "$LINE" >> "$OUT" 2>/dev/null; then
  echo "[snapshot] saved to $OUT"
  printf '%s\n' "$LINE"
else
  echo "[snapshot] cannot write $OUT; skipped" >&2
fi
exit 0
