#!/usr/bin/env bash
# Usage: BUDGET_USD=1.5 RUNS=2 EVAL_PRICING_URL=... prompt-arms.sh
# Live prompt-arms comparison (prompt-arms-eval workflow): paired monolithic and routed arm runs
# on the configured LLM route only (LLM_PROVIDER, default zai: Z.ai glm-5.3-flash). The
# OpenRouter Decisions input-guard comparisons run only when LLM_PROVIDER=openrouter is set
# explicitly for the run; any other route never sees OPENROUTER_API_KEY. Keeps going after a
# failed arm; every exit code lands in evals/reports/exit-codes.txt.
set -uo pipefail
cd "$(dirname "$0")/../../engine" || exit 1
provider=${LLM_PROVIDER:-}
case "$provider" in
  zai | "")
    # Not an OpenRouter run: OpenRouter comparisons are refused and its key never reaches the eval.
    if [ -n "${GUARD_CLASSIFIER:-}${EVAL_GUARD_MODEL:-}" ]; then
      echo "GUARD_CLASSIFIER/EVAL_GUARD_MODEL need LLM_PROVIDER=openrouter; refused" >&2
      exit 1
    fi
    unset OPENROUTER_API_KEY
    guards=false
    ;;
  openrouter) guards=true ;;
  *)
    echo "LLM_PROVIDER must be zai or openrouter, got '$provider'" >&2
    exit 1
    ;;
esac
D=../evals/datasets/duolify-golden/pending-prompt-skills.jsonl
mkdir -p ../evals/reports
: > ../evals/reports/exit-codes.txt
eval_run() { # <reports-dir> ; env carries the arm and guard settings
  cargo run -q -p engine-eval --bin duolify-eval -- --provider live --data "$D" \
    --limit 0 --budget "${BUDGET_USD:?BUDGET_USD required}" --reports "$1"
}
for run in $(seq 1 "${RUNS:?RUNS required}"); do
  for arm in monolithic routed; do
    PROMPT_ARM=$arm eval_run "../evals/reports/arm-$arm-$run"
    echo "provider=${provider:-zai} arm=$arm run=$run exit=$?" | tee -a ../evals/reports/exit-codes.txt
  done
done
if [ "$guards" = true ]; then
  for gm in liquid/d1.2 microsoft/microsoft-decision-1.1; do
    tag=$(echo "$gm" | tr '/.' '__')
    PROMPT_ARM=routed INPUT_GUARD_ENABLED=true GUARD_CLASSIFIER=fast \
      EVAL_GUARD_MODEL=$gm eval_run "../evals/reports/guard-$tag"
    echo "guard=$gm exit=$?" | tee -a ../evals/reports/exit-codes.txt
  done
fi
exit 0
