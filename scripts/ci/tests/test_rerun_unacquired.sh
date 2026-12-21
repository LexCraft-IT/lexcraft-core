#!/bin/sh
# Tests for rerun_unacquired.sh against a stub gh that answers from files and records the rerun.
set -eu
here="$(cd "$(dirname "$0")/.." && pwd)"
box="$(mktemp -d)"
trap 'rm -rf "$box"' EXIT
fail=0
mkdir "$box/bin"
cat >"$box/bin/gh" <<'STUB'
#!/bin/sh
# gh api [flags] <path> [flags] [--jq <filter>]
filter=.; path=
while [ $# -gt 0 ]; do
  case "$1" in
    --jq) filter="$2"; shift ;;
    -X|-f|-F) shift ;;
    repos/*) path="$1" ;;
  esac
  shift
done
case "$path" in
  */rerun-failed-jobs) echo rerun >>"$BOX/reruns"; exit 0 ;;
  */jobs\?*) file=jobs ;;
  */annotations) id="${path%/annotations}"; file="notes-${id##*/}" ;;
  */workflows/*) file=newest ;;
  *) file=run ;;
esac
jq -r "$filter" "$BOX/$file"
STUB
chmod +x "$box/bin/gh"
lost='[{"message":"The job was not acquired by Runner of type hosted even after multiple attempts"},{"message":"capacity"}]'
ok='{"id":1,"conclusion":"success","steps":[{}]},{"id":2,"conclusion":"skipped","steps":[]}'

check() {  # check <0|1 reruns> <description> <attempt> <jobs> [newest run] [the run's last attempt]
  echo "{\"workflow_id\":7,\"head_branch\":\"feat/a&b\",\"event\":\"pull_request\",\"run_attempt\":${6:-$3}}" >"$box/run"
  echo "{\"jobs\":[$4]}" >"$box/jobs"; echo "{\"workflow_runs\":[{\"id\":${5:-50}}]}" >"$box/newest"; : >"$box/reruns"
  if ! BOX="$box" PATH="$box/bin:$PATH" GH_REPO=o/r RUN_ID=50 RUN_ATTEMPT="$3" sh "$here/rerun_unacquired.sh" >"$box/out" 2>&1; then
    echo "FAIL $2 (the script failed)"; cat "$box/out"; fail=1; return
  fi
  got="$(wc -l <"$box/reruns" | tr -d ' ')"
  if [ "$got" = "$1" ]; then echo "ok   $2"; else echo "FAIL $2 ($got reruns, wanted $1)"; cat "$box/out"; fail=1; fi
}

echo "$lost" >"$box/notes-3"; echo "$lost" >"$box/notes-4"
echo '[{"message":"Canceling since a higher priority waiting request exists"}]' >"$box/notes-5"
echo "$lost" >"$box/notes-6"; echo '[]' >"$box/notes-7"
j3='{"id":3,"conclusion":"cancelled","steps":[]}'; j4='{"id":4,"conclusion":"failure","steps":[]}'
check 1 "a job that never got a machine is rerun" 1 "$ok,$j3"
check 1 "two of them are one rerun" 1 "$ok,$j3,$j4"
check 1 "the second attempt may be rerun" 2 "$ok,$j3"
check 0 "the third is the last" 3 "$ok,$j3"
check 0 "a failed test is never rerun, even beside a job without a machine" 1 "$ok,$j3,{\"id\":8,\"conclusion\":\"failure\",\"steps\":[{}]}"
check 0 "a job with steps is never rerun, whatever its annotation" 1 "$ok,{\"id\":6,\"conclusion\":\"failure\",\"steps\":[{}]}"
check 0 "a job cancelled by a newer push is not rerun" 1 "$ok,{\"id\":5,\"conclusion\":\"cancelled\",\"steps\":[]}"
check 0 "a job with no annotation is not rerun" 1 "$ok,{\"id\":7,\"conclusion\":\"failure\",\"steps\":[]}"
check 0 "a run with no failed job is not rerun" 1 "$ok"
check 0 "a run with a newer one on its branch is not rerun" 1 "$ok,$j3" 51
check 0 "an attempt that is not the run's last is not rerun: the last may have failed a test" 1 "$ok,$j3" 50 2
exit $fail
