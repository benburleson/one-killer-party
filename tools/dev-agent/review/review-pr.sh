#!/usr/bin/env bash
# Review the current head of an upstream PR with Codex and post the result on the PR.
# Usage: review-pr.sh <pr-number>
# Env: REVIEW_STATE (default ~/.local/state/okp-review), REVIEW_DRY_RUN=1 (print instead of posting; uses its own
#      state so it never consumes a real round), REVIEW_EXTRA_ROUND=1 (owner authorized a round beyond 3),
#      REVIEW_REPO (repository checkout; default: the one containing this script).
# Posts a PR comment and a commit status "codex-review" on the reviewed head: success only for a valid approve.
# The status is informational; the owner still approves and merges.
# Rerunning on an already reviewed head only finishes any unfinished publication; it never reviews twice.
set -euo pipefail
N=$1
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=${REVIEW_REPO:-$(git -C "$HERE" rev-parse --show-toplevel)}
SLUG=$(git -C "$REPO" remote get-url upstream | sed -E 's#^(https://github.com/|git@github.com:)##; s#\.git$##')
STATE=${REVIEW_STATE:-$HOME/.local/state/okp-review}
[[ ${REVIEW_DRY_RUN:-} == 1 ]] && STATE=$STATE/dry-run
STATE=$STATE/repos/$(printf '%s' "$SLUG" | tr -c 'A-Za-z0-9._-' '_')   # all state is per upstream repository
export REVIEW_RECORDS=$STATE/records/pr-$N   # per PR: two PRs may share a head SHA
INDEX=$STATE/pr-$N.log   # one line per review: <round> <sha> <record dir or ->
CONTEXT=codex-review
mkdir -p "$REVIEW_RECORDS"; touch "$INDEX"

# One invocation per PR at a time: round allocation, review and publication are serialized.
LOCK=$STATE/pr-$N.lock   # O_EXCL via bash noclobber; removed on exit
( set -C; echo $$ > "$LOCK" ) 2>/dev/null || { echo "another review of PR #$N is running ($LOCK)" >&2; exit 6; }
EV=""; trap 'rm -rf "$LOCK" ${EV:+"$EV"}' EXIT

pr=$(gh pr view "$N" -R "$SLUG" --json state,headRefOid,baseRefName,body,closingIssuesReferences)
[[ $(jq -r .state <<<"$pr") == OPEN ]] || { echo "PR #$N is not open" >&2; exit 2; }
S=$(jq -r .headRefOid <<<"$pr"); BASE_REF=$(jq -r .baseRefName <<<"$pr")

publish() {   # <round> <record dir or ->
  local round=$1 out=$2 verdict blocking state desc body now
  now=$(gh pr view "$N" -R "$SLUG" --json headRefOid --jq .headRefOid)
  if [[ $now != "$S" ]]; then echo "head moved to $now; result for $S not posted (stale)" >&2; exit 5; fi
  if [[ $out != - && -f $out/output.json ]] && grep -q '^valid=yes$' "$out/record.txt"; then
    verdict=$(jq -r .verdict "$out/output.json"); blocking=$(jq '[.findings[]|select(.blocking)]|length' "$out/output.json")
  else
    verdict=invalid; blocking=0
  fi
  if [[ $verdict == approve ]]; then state=success; else state=failure; fi
  desc="Round $round: $verdict, $blocking blocking"
  body=$(mktemp "${TMPDIR:-/tmp}/okp-review-body-XXXXXX")
  {
    echo "## Codex review, round $round: \`$verdict\`"
    echo
    echo "Candidate \`$S\`. Read-only Codex on an immutable snapshot; instructions v3."
    if [[ $verdict != invalid ]]; then
      echo "Base \`$(sed -n 's/^base_sha=//p' "$out/record.txt")\`. Output sha256 \`$(shasum -a 256 < "$out/output.json" | cut -d' ' -f1)\`."
      echo; jq -r .summary "$out/output.json"
      if [[ $(jq '.findings|length' "$out/output.json") != 0 ]]; then
        echo; echo "| ID | Severity | Blocking | Location | Finding | Required outcome |"; echo "|---|---|---|---|---|---|"
        jq -r '.findings[] | [.id, .severity, (if .blocking then "yes" else "no" end), .location, .evidence, .required_outcome]
          | map(gsub("\\|"; "\\|") | gsub("\n"; " ")) | "| " + join(" | ") + " |"' "$out/output.json"
      fi
    else
      echo; echo "The review output was invalid (malformed, missing, wrong SHA or snapshot changed). This is never an approval; the owner decides how to proceed."
    fi
    if (( round >= 3 )) && [[ $verdict != approve ]]; then echo; echo "Review bound of 3 rounds reached: open findings escalate to the owner."; fi
    echo; echo "<sub>Informational; the owner approves and merges.</sub>"
  } > "$body"
  local existing me marks=$STATE/pr-$N-$S marker="<!-- codex-review pr=$N sha=$S round=$round -->"
  echo "$marker" >> "$body"
  if [[ ${REVIEW_DRY_RUN:-} == 1 ]]; then
    echo "DRY RUN status=$state context=$CONTEXT description=\"$desc\""; cat "$body"
  else
    # The marker makes the comment idempotent: an ambiguous earlier attempt may have posted it.
    if [[ ! -e $marks.comment ]]; then
      # Only our own comment counts: anyone can post the marker text.
      me=$(gh api user --jq .login)
      existing=$(gh api "repos/$SLUG/issues/$N/comments" --paginate --jq ".[] | select(.user.login == \"$me\") | .body")
      grep -qF -- "$marker" <<<"$existing" || gh pr comment "$N" -R "$SLUG" --body-file "$body" >/dev/null
    fi
    touch "$marks.comment"
    [[ -e $marks.status ]] || { gh api -X POST "repos/$SLUG/statuses/$S" -f state="$state" -f context="$CONTEXT" \
      -f description="$desc" >/dev/null; touch "$marks.status"; }
    echo "posted: $CONTEXT=$state ($desc) on $S"
  fi
  rm -f "$body"
}

# Already reviewed: only finish publication.
if line=$(grep " $S " "$INDEX"); then
  if [[ ${REVIEW_DRY_RUN:-} != 1 && -e $STATE/pr-$N-$S.comment && -e $STATE/pr-$N-$S.status ]]; then
    echo "head $S already reviewed and posted" >&2; exit 2
  fi
  read -r r _ out <<<"$line"; publish "$r" "$out"; exit 0
fi

ROUND=$(( $(wc -l < "$INDEX") + 1 ))
if (( ROUND > 3 )) && [[ ${REVIEW_EXTRA_ROUND:-} != 1 ]]; then
  echo "review bound reached (3 rounds): escalate open findings to the owner" >&2; exit 4
fi
run=$(gh run list -R "$SLUG" --commit "$S" --workflow ci.yml --limit 1 --json databaseId,status,conclusion --jq '.[0] // empty')
[[ -n $run && $(jq -r .status <<<"$run") == completed ]] || { echo "CI on $S has not finished" >&2; exit 3; }

git -C "$REPO" fetch -q upstream "pull/$N/head" "$BASE_REF"
git -C "$REPO" cat-file -e "$S^{commit}"
B=$(git -C "$REPO" merge-base "$S" "upstream/$BASE_REF")

EV=$(mktemp -d "${TMPDIR:-/tmp}/okp-review-ev-XXXXXX")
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
  while read -r r sha dir; do
    if [[ $dir != - && -f $dir/output.json ]] && grep -q '^valid=yes$' "$dir/record.txt"; then
      cp "$dir/output.json" "$EV/previous-rounds/round-$r.json"
    else
      echo "Round $r on $sha produced no valid review output." > "$EV/previous-rounds/round-$r-invalid.txt"
    fi
  done < "$INDEX"
fi

set +e; OUT=$("$HERE/run-review.sh" "$REPO" "$S" "$B" "$ROUND" "$EV" | tail -1; exit "${PIPESTATUS[0]}"); rc=$?; set -e
(( rc == 2 )) && { echo "review not started (record reserved or usage error); nothing indexed" >&2; exit 2; }
[[ -n $OUT && -d $OUT ]] || OUT=-
echo "$ROUND $S $OUT" >> "$INDEX"
publish "$ROUND" "$OUT"
