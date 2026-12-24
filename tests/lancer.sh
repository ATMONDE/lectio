#!/bin/bash
# Lance les tests, 4 à la fois : ./tests/lancer.sh [noms…]
# Il faut Node avec Playwright, et Python avec reportlab, pypdf, python-docx, python-pptx et Pillow.
cd "$(dirname "$0")" || exit 1
mkdir -p "${TMPDIR:-/tmp}/lectio-tests/images"
python3 faire-pdf.py >/dev/null || exit 1
python3 faire-documents.py "${TMPDIR:-/tmp}/lectio-tests/documents" || exit 1
python3 faire-diapos.py "${TMPDIR:-/tmp}/lectio-tests/documents" || exit 1
[ $# -gt 0 ] && list=$(printf '%s.test.js\n' "$@") || list=$(ls ./*.test.js)
printf '%s\n' $list | xargs -P 4 -I{} bash -c 'out=$(timeout 240 node {} 2>&1); code=$?; bad=$(grep -E "^(FAIL|ÉCHEC)" <<<"$out"); echo "$(basename {} .test.js) : $(grep -c ^PASS <<<"$out") réussis, $(grep -c ^FAIL <<<"$out") ratés"; [ -n "$bad" ] && echo "$bad" | cut -c1-600; [ $code = 0 ] && [ -z "$bad" ]'
