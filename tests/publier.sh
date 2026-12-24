#!/bin/bash
# Publie le commit courant et vérifie que le site sert bien ces fichiers.
cd "$(dirname "$0")/.." || exit 1
site=https://lectio-ivory.vercel.app
want=$(grep -o 'lectio-shell-v[0-9]*' sw.js | head -1)
for branch in "$(git branch --show-current)" main; do git push origin "HEAD:$branch" 2>&1 | tail -1; done
for i in $(seq 1 40); do
  got=$(curl -s --max-time 15 "$site/sw.js?$i$RANDOM" | grep -o 'lectio-shell-v[0-9]*' | head -1)
  [ "$got" = "$want" ] && break
  sleep 6
done
echo "attendu $want, en ligne $got"
bad=0
for file in index.html manifest.webmanifest $(find src -type f); do
  for try in 1 2 3; do curl -s --max-time 20 "$site/$file" | cmp -s - "$file" && continue 2; sleep 2; done
  echo "différent : $file"; bad=1
done
[ $bad = 0 ] && echo "tous les fichiers sont identiques en ligne"
