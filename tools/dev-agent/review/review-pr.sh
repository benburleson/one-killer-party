#!/usr/bin/env bash
# Review the current head of an upstream PR with Codex and post the result on the PR.
# Usage: review-pr.sh <pr-number>
# Env: REVIEW_RECORDS (default ~/.local/state/okp-review/records), REVIEW_DRY_RUN=1 (print instead of posting),
#      REVIEW_EXTRA_ROUND=1 (owner authorized a round beyond the bound of 3).
# Posts a PR comment and a commit status "codex-review" on the reviewed head: success only for a valid approve.
# The status is informational; the owner still approves and merges.
set -euo pipefail
N=$1
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(git -C "$HERE" rev-parse --show-toplevel)
SLUG=$(git -C "$REPO" remote get-url upstream | sed -E 's#^(https://github.com/|git@github.com:)##; s#\.git$##')
RECORDS=${REVIEW_RECORDS:-$HOME/.local/state/okp-review/records}
INDEX=$RECORDS/../pr-$N.log
CONTEXT=codex-review
mkdir -p "$RECORDS"; touch "$INDEX"

pr=$(gh pr view "$N" -R "$SLUG" --json state,headRefOid,baseRefName,body,closingIssuesReferences)
[[ $(jq -r .state <<<"$pr") == OPEN ]] || { echo "PR #$N is not open" >&2; exit 2; }
S=$(jq -r .headRefOid <<<"$pr"); BASE_REF=$(jq -r .baseRefName <<<"$pr")
git -C "$REPO" fetch -q upstream "pull/$N/head" "$BASE_REF"
[[ $(git -C "$REPO" rev-parse FETCH_HEAD) == "$S" ]] || git -C "$REPO" cat-file -e "$S^{commit}"
B=$(git -C "$REPO" merge-base "$S" "upstream/$BASE_REF")

ROUND=$(( $(wc -l < "$INDEX") + 1 ))
if grep -q " $S " "$INDEX"; then echo "head $S already reviewed (see $INDEX)" >&2; exit 2; fi
if (( ROUND > 3 )) && [[ ${REVIEW_EXTRA_ROUND:-} != 1 ]]; then
  echo "review bound reached (3 rounds): escalate open findings to the owner" >&2; exit 4
fi

run=$(gh run list -R "$SLUG" --commit "$S" --workflow ci.yml --limit 1 --json databaseId,status,conclusion --jq '.[0] // empty')
[[ -n $run && $(jq -r .status <<<"$run") == completed ]] || { echo "CI on $S has not finished" >&2; exit 3; }

EV=$(mktemp -d "${TMPDIR:-/tmp}/okp-review-ev-XXXXXX"); trap 'rm -rf "$EV"' EXIT
{ echo "UNTRUSTED: PR #$N description, written by the implementing agent."; echo; jq -r .body <<<"$pr"; } > "$EV/pr-body.md"
gh run view "$(jq -r .databaseId <<<"$run")" -R "$SLUG" --json conclusion,databaseId,headSha,jobs \
  --jq '{conclusion,databaseId,headSha,jobs:[.jobs[]|{name,conclusion}]}' > "$EV/ci.json"
issues=$( { jq -r '.closingIssuesReferences[].number' <<<"$pr"
  jq -r .body <<<"$pr" | grep -oiE '(addresses|fixes|closes|resolves|refs) #[0-9]+' | grep -oE '[0-9]+' || true; } | sort -un)
for i in $issues; do
  gh issue view "$i" -R "$SLUG" --json number,title,body --jq '"# Issue #\(.number): \(.title)\n\n\(.body)"' > "$EV/issue-$i.md"
done
if [[ -s $INDEX ]]; then
  mkdir -p "$EV/previous-rounds"
  while read -r r sha dir; do [[ -f $dir/output.json ]] && cp "$dir/output.json" "$EV/previous-rounds/round-$r.json"; done < "$INDEX"
fi

set +e; OUT=$("$HERE/run-review.sh" "$REPO" "$S" "$B" "$ROUND" "$EV" | tail -1); rc=$?; set -e
echo "$ROUND $S $OUT" >> "$INDEX"

now=$(gh pr view "$N" -R "$SLUG" --json headRefOid --jq .headRefOid)
if [[ $now != "$S" ]]; then echo "head moved to $now during review; result not posted (stale)" >&2; exit 5; fi

if (( rc == 0 )); then
  verdict=$(jq -r .verdict "$OUT/output.json"); blocking=$(jq '[.findings[]|select(.blocking)]|length' "$OUT/output.json")
else
  verdict=invalid; blocking=0
fi
if [[ $verdict == approve ]]; then state=success; else state=failure; fi
desc="Round $ROUND: $verdict, $blocking blocking"
body=$(mktemp "${TMPDIR:-/tmp}/okp-review-body-XXXXXX")
{
  echo "## Codex review, round $ROUND: \`$verdict\`"
  echo
  echo "Candidate \`$S\`, base \`$B\`. Read-only Codex on an immutable snapshot; instructions v3."
  if (( rc == 0 )); then
    echo "Output sha256 \`$(shasum -a 256 < "$OUT/output.json" | cut -d' ' -f1)\`."
    echo; jq -r .summary "$OUT/output.json"
    if [[ $(jq '.findings|length' "$OUT/output.json") != 0 ]]; then
      echo; echo "| ID | Severity | Blocking | Location | Finding | Required outcome |"; echo "|---|---|---|---|---|---|"
      jq -r '.findings[] | [.id, .severity, (if .blocking then "yes" else "no" end), .location, .evidence, .required_outcome]
        | map(gsub("\\|"; "\\|") | gsub("\n"; " ")) | "| " + join(" | ") + " |"' "$OUT/output.json"
    fi
  else
    echo; echo "The review output was invalid (malformed, missing, wrong SHA or snapshot changed). This is never an approval; the owner decides how to proceed."
  fi
  (( ROUND >= 3 )) && [[ $verdict != approve ]] && { echo; echo "Review bound of 3 rounds reached: open findings escalate to the owner."; }
  echo; echo "<sub>Informational; the owner approves and merges.</sub>"
} > "$body"

if [[ ${REVIEW_DRY_RUN:-} == 1 ]]; then
  echo "DRY RUN status=$state context=$CONTEXT description=\"$desc\""; cat "$body"
else
  gh pr comment "$N" -R "$SLUG" --body-file "$body" >/dev/null
  gh api -X POST "repos/$SLUG/statuses/$S" -f state="$state" -f context="$CONTEXT" -f description="$desc" >/dev/null
  echo "posted: $CONTEXT=$state ($desc) on $S"
fi
rm -f "$body"
