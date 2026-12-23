#!/bin/sh
# TT-32 spike. Breaks one rule at a time and expects the named property to
# fail, so a pass on the real rules means something. Usage: mutate.sh [names]
cd "$(dirname "$0")/../.." || exit 1
P=src/server/domain/pipeline.ts
M=spikes/tla/items-one-question.tla.ts
one() { # name, expected property, file, perl edit
  dir=$(mktemp -d); mkdir -p "$dir/$(dirname "$3")"
  perl -0pe "$4" "$3" > "$dir/$3"
  if cmp -s "$3" "$dir/$3"; then echo "$1: EDIT DID NOTHING"; return; fi
  out=$(OVERLAY="$dir" spikes/tla/run.sh "$M" 2>&1)
  echo "$1: expected $2; got $(echo "$out" | grep -E 'violated|No error|TlaError|TlaTypeScriptError' | head -1)"
  rm -r "$dir"
}
for m in "${@:-all}"; do
  case $m in
    hold) one hold heldNeverMovesOrClaims $P 's/if \(item\.holdKind === null\) return null;/return null;/' ;;
    foreign) one foreign onlyForceEndsOthersClaim $P 's/if \(actor\.kind === "owner"\) return null;/return null;/' ;;
    gate) one gate questionGate $P 's/item\.openQuestions > 0 &&/false \&\&/' ;;
    live) one live goingLiveReleases $P 's/if \(to === "live" && item\.claimedBy !== null\) return "release";//' ;;
    start) one start startingClaims $P 's/return "claim";/return "keep";/' ;;
    moves) one moves allowedMovesAgree $P 's/ok: false,/ok: true,/' ;;
    takeover) one takeover neverTakesOver $M 's/  if \(claimedBy !== "none" && claimedBy !== who\) return;\n//' ;;
  esac
done
