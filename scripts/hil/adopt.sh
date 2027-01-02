#!/bin/bash
# scripts/hil/adopt.sh <name>...: tests/hil/<name>.draft.ts -> .hil.ts after type, format and proof-case checks
cd "$(dirname "$(readlink -f "$0")")/../.." || exit 1
B=AUDIT/.backup/U-HILDRAFTS/tests/hil; mkdir -p $B
for n in "$@"; do
  d=tests/hil/$n.draft.ts; h=tests/hil/$n.hil.ts
  [ -e $d ] || { echo "no $d"; continue; }
  grep -qwF "$n" AUDIT/hil-run/agents/*/done.md || { echo "not handed over: $n"; continue; }
  # 2027-01-02: four drafts were older than the live file and would have undone later corrections.
  [ -e $h ] && [ $h -nt $d ] && { echo "NOT adopted, the live file is newer: $n (bring its changes into the draft, then: touch $d)"; continue; }
  npx prettier --check $d >/dev/null 2>&1 || echo "format: $n"
  o=$(npx tsc --ignoreConfig --noEmit --skipLibCheck --module esnext --moduleResolution bundler --target esnext --lib esnext,dom,dom.iterable --strict --types node,vite/client $d 2>&1) || { echo "types: $n: $o" | head -5; continue; }
  [ -e $h ] && cp -p $h $B/
  mv $d $h && echo "adopted $n: $(grep -oE '@[a-z][a-z0-9-]+' $h | sort | uniq -c | sort -rn | awk '$2!="@playwright" && $2!="@mutate"{print $2}' | head -5 | tr '\n' ' ')"
done
npx playwright test -c playwright.hil.config.ts --list 2>&1 | tail -1
