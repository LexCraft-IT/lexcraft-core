#!/bin/sh
# Which systems the job «Local mode» (ci.yml) runs on, as a JSON list for its matrix; [] when it need not run.
#   git -c core.quotePath=false diff --no-renames --name-only <base> <head> | sh scripts/ci/local_mode_systems.sh <event> <base branch>
# - a push, and a pull request into main: Linux, Windows and macOS;
# - any other pull request: nothing if it touches none of what local mode is made of; else Linux, and Windows too when
#   it touches what differs between systems (folders, files, zips, start-up, dependencies). macOS waits for the merge:
#   its machines are few, and in a month it found no defect that the others had not (G-854).
# When in doubt it runs everywhere: no list of files, or an event it does not know.
set -eu
all='["ubuntu-latest","windows-latest","macos-latest"]'
[ "${1:-}" = pull_request ] && [ -n "${2:-}" ] && [ "$2" != main ] || { echo "$all"; exit 0; }
files="$(cat)"
[ -n "$files" ] || { echo "$all"; exit 0; }

# Neither built nor read by the tests.
files="$(printf '%s\n' "$files" | grep -vE '^apps/server/([^/]*\.md|Dockerfile|\.dockerignore|\.gitignore|\.env\.example)$' || true)"
[ -n "$files" ] || { echo '[]'; exit 0; }

touches() { printf '%s\n' "$files" | grep -qE "$1"; }

touches '^(apps/server/|conventions$|\.gitmodules$|\.github/workflows/ci\.yml$|scripts/ci/local_mode_systems\.sh$)' || { echo '[]'; exit 0; }

# What differs between systems: the server's code that reads or writes files, paths, zips or processes; what builds and
# starts it; its dependencies; the tests of all these. Of src/local and tests/local everything counts, a new file
# included, but the HTTP side and the SQL named in `portable`.
portable='^apps/server/(src|tests)/local/(access|checks|community[A-Za-z]*|dates|dialect|guards|localSql|online|onlineStatus|profile|schema|scrapers|serverGate|sources[A-Za-z]*|work[A-Za-z]*)(\.test)?\.ts$|^apps/server/tests/local/(skips|work-files)\.txt$'
files="$(printf '%s\n' "$files" | grep -vE "$portable" || true)"
windows='^(\.github/workflows/ci\.yml|scripts/ci/local_mode_systems\.sh)$'
windows="$windows"'|^apps/server/([^/]+$|scripts/)'
windows="$windows"'|^apps/server/(src|tests)/local/|^apps/server/src/pratica/'
windows="$windows"'|^apps/server/src/routes/praticaFiles\.ts$|^apps/server/tests/praticaFiles'
windows="$windows"'|^apps/server/src/work/((archive|documents|excel|folder|templates|upgrade)/|classes\.ts$)'
windows="$windows"'|^apps/server/src/work/service/document(s|Drafts)\.ts$|^apps/server/tests/(localRun|setup|globalSetup)\.ts$'
windows="$windows"'|^apps/server/tests/work/(fixtures/|support|aesZip|archive|classes|document|excel|firm|folder|template|upgrade)'
if touches "$windows"; then echo '["ubuntu-latest","windows-latest"]'; else echo '["ubuntu-latest"]'; fi
