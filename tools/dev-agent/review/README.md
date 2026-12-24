# Independent review tool (AW3)

Claude implements; Codex reviews. `review-pr.sh <pr>` reviews the exact current head of an upstream PR and posts
the result on the PR as a comment and a `codex-review` commit status (`success` only for a valid `approve`).
The status is informational: the owner still approves and merges.

```sh
tools/dev-agent/review/review-pr.sh 123              # review and post
REVIEW_DRY_RUN=1 tools/dev-agent/review/review-pr.sh 123   # review, print instead of posting
```

What it does, in order:
1. Refuses if the PR is closed, the head was already reviewed, CI on the head has not finished, or 3 rounds are
   used up (`REVIEW_EXTRA_ROUND=1` only when the owner authorizes another round).
2. Builds the evidence bundle: linked issues, CI results for the head, previous rounds' outputs, and the PR
   description labeled untrusted. `run-review.sh` adds the exact diff against the merge base.
3. `run-review.sh` archives the exact head into a read-only snapshot outside every worktree, records its
   manifest, and runs Codex read-only and ephemeral with stdin closed. Codex gets the fixed instructions
   (`instructions-v3.md`) and schema. Invalid output is rerun once; it never counts as approval. A changed
   snapshot invalidates the review.
4. Does not post if the PR head moved during the review. Rerunning on a reviewed head only finishes an
   interrupted publication (comment, then status), never a second review. One invocation per PR at a time.

Records and state stay local, outside the repository (`REVIEW_STATE`, default `~/.local/state/okp-review`).
Dry runs use separate state, so they never consume a real round.
Run it from an up-to-date `main` checkout, with no implementation session running.
Owner override: the owner merges; the agent records that as owner-accepted, not reviewer-approved.
