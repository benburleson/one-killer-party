#!/usr/bin/env bash
# Independent review of one exact candidate SHA by a read-only, ephemeral Codex session.
# Usage: run-review.sh <repo> <candidate-sha> <base-sha> <round> <evidence-dir>
# Prints the record directory on the last line. Exit 0: valid review (any verdict); 1: invalid review (recorded);
# 2: not started (usage error or record already reserved; nothing recorded).
# Serialization: no implementation session may run during this script (supervisor's responsibility).
set -euo pipefail
REPO=$1; S=$2; B=$3; ROUND=$4; EV=$5
HERE=$(cd "$(dirname "$0")" && pwd)
IV=v3
INSTR=$HERE/instructions-$IV.md; SCHEMA=$HERE/schema-v1.json
CODEX=${CODEX:-codex}
RECORDS=${REVIEW_RECORDS:-$HOME/.local/state/okp-review/records}
[[ $S =~ ^[0-9a-f]{40}$ && $B =~ ^[0-9a-f]{40}$ ]] || { echo "full 40-character SHAs required" >&2; exit 2; }
OUT=$RECORDS/$S-r$ROUND
mkdir -p "$RECORDS"
# Atomic reservation: bash's noclobber redirection opens with O_EXCL; mkdir binaries differ in race behavior.
{ ( set -C; : > "$OUT.reserved" ) && mkdir "$OUT"; } 2>/dev/null || { echo "record already exists: $OUT" >&2; exit 2; }
SNAP=$(mktemp -d "${TMPDIR:-/tmp}/okp-review-snap-XXXXXX")
cleanup() { chmod -R u+w "$SNAP" 2>/dev/null || true; rm -rf "$SNAP"; }
trap cleanup EXIT
rec() { echo "$1=$2" >> "$OUT/record.txt"; }
sha() { shasum -a 256 | cut -d' ' -f1; }
manifest() { (cd "$1" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 shasum -a 256); }
: > "$OUT/record.txt"
rec start "$(date -u +%FT%TZ)"; rec candidate_sha "$S"; rec base_sha "$B"; rec round "$ROUND"
rec tool_commit "$(git -C "$HERE" rev-parse HEAD 2>/dev/null || echo unknown)"

# Snapshot: exact tree, outside every worktree, full-file manifest, read-only. Raw blobs only: candidate
# .gitattributes (export-ignore, export-subst, eol, filters) must not change what the reviewer sees.
# Regular files are written byte for byte from their blobs; symlinks and submodules are not materialized.
git -C "$REPO" ls-tree -r -z "$S" > "$OUT/tree.z"
while IFS= read -r -d '' entry; do
  meta=${entry%%$'\t'*}; path=${entry#*$'\t'}
  read -r mode type blob <<<"$meta"
  [[ $type == blob && $mode == 100* ]] || continue
  mkdir -p "$SNAP/$(dirname -- "$path")"
  git -C "$REPO" cat-file blob "$blob" > "$SNAP/$path"
  [[ $mode == 100755 ]] && chmod +x "$SNAP/$path"
  printf '%s %s\0' "$blob" "$path" >> "$OUT/tree-files.z"
done < "$OUT/tree.z"
: >> "$OUT/tree-files.z"
# Verify: the snapshot holds exactly those files with exactly those blobs (NUL-delimited, binary-safe).
(cd "$SNAP" && find . -type f -print0 | while IFS= read -r -d '' f; do
  f=${f#./}; printf '%s %s\0' "$(git hash-object --no-filters -- "$f")" "$f"; done) > "$OUT/snap-files.z"
if ! cmp -s <(tr '\0' '\n' < "$OUT/tree-files.z" | LC_ALL=C sort) <(tr '\0' '\n' < "$OUT/snap-files.z" | LC_ALL=C sort); then
  rec snapshot_tree_check MISMATCH; rec valid NO; echo "snapshot does not match candidate tree" >&2; echo "$OUT"; exit 1
fi
rec tree "$(git -C "$REPO" rev-parse "$S^{tree}")"; rec snapshot_tree_check match
manifest "$SNAP" > "$OUT/manifest-pre.txt"
chmod -R a-w "$SNAP"
rec manifest_sha256 "$(sha < "$OUT/manifest-pre.txt")"

# Evidence bundle: supplied files plus the exact diff against base.
BUNDLE=$OUT/bundle; mkdir -p "$BUNDLE"; cp -R "$EV"/. "$BUNDLE"/
git -C "$REPO" diff "$B" "$S" > "$BUNDLE/diff-against-base.patch"
git -C "$REPO" diff --stat "$B" "$S" > "$BUNDLE/diff-stat.txt"
manifest "$BUNDLE" > "$OUT/bundle-manifest.txt"
rec bundle_sha256 "$(sha < "$OUT/bundle-manifest.txt")"
rec instructions_version "$IV"
rec instructions_sha256 "$(sha < "$INSTR")"
rec schema_sha256 "$(sha < "$SCHEMA")"

PROMPT="$(cat "$INSTR")

EVIDENCE: the evidence bundle is the directory $BUNDLE (read-only use). candidate_sha=$S base_sha=$B.
Files in the bundle written by the implementing agent are labeled as untrusted."
attempt() {
  # stdin closed: codex otherwise waits on an open stdin.
  "$CODEX" exec -s read-only --ephemeral --skip-git-repo-check --output-schema "$SCHEMA" -C "$SNAP" \
    --json -o "$OUT/output.json" "$PROMPT" < /dev/null > "$OUT/events-$1.jsonl" 2> "$OUT/stderr-$1.txt"
}
# Full check against schema-v1.json (exact keys and types), then SHA, version and approval consistency.
valid() {
  jq -e -s --arg s "$S" --arg b "$B" --arg iv "$IV" '
    def str: type == "string";
    def finding: type == "object"
      and (keys == ["blocking","category","evidence","id","location","required_outcome","severity"])
      and (.id|str) and (.category|str) and (.location|str) and (.evidence|str) and (.required_outcome|str)
      and (.severity|IN("critical","high","medium","low")) and (.blocking|type == "boolean");
    length == 1 and (.[0] | type == "object"
      and (keys == ["base_sha","candidate_sha","findings","instructions_version","review_type","summary","verdict"])
      and .review_type == "implementation" and .candidate_sha == $s and .base_sha == $b
      and .instructions_version == $iv and (.summary|str)
      and (.verdict|IN("approve","changes_required","escalate"))
      and (.findings|type == "array" and all(.[]; finding))
      and ((.verdict != "approve") or ([.findings[]|select(.blocking)]|length == 0)))' "$OUT/output.json" >/dev/null 2>&1
}
ok=0
for a in 1 2; do   # rerun once on malformed, missing or failed output
  rm -f "$OUT/output.json"
  if attempt "$a" && valid; then ok=1; rec attempts "$a"; break; fi
done

# The snapshot must not have changed.
manifest "$SNAP" > "$OUT/manifest-post.txt"
if cmp -s "$OUT/manifest-pre.txt" "$OUT/manifest-post.txt"; then rec manifest_post match; else rec manifest_post MISMATCH; ok=0; fi

rec end "$(date -u +%FT%TZ)"
[[ -f $OUT/output.json ]] && rec output_sha256 "$(sha < "$OUT/output.json")"
usage=$(cat "$OUT"/events-*.jsonl 2>/dev/null | jq -c 'select(.type=="turn.completed") | .usage' 2>/dev/null | tail -1 || true)
rec codex_usage "${usage:-unavailable}"
if (( ok )); then
  rec valid yes; rec verdict "$(jq -r .verdict "$OUT/output.json")"
  rec blocking "$(jq '[.findings[]|select(.blocking)]|length' "$OUT/output.json")"
  echo "$OUT"
else
  rec valid NO; echo "REVIEW INVALID: never treated as approval" >&2; echo "$OUT"; exit 1
fi
