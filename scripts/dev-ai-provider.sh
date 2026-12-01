# Sourced, not executed: `enx_api_dotenv=<path to enx-api/.env>; . scripts/dev-ai-provider.sh`.
# Used by enx-api's `task dev` and by `task pr:verify`.
#
# AI features need a provider. Unless one is already set (in the shell or in
# the given enx-api .env), take HomeLab's DeepSeek key from rbw into this
# shell's environment only: no file is written and nothing is printed. With
# rbw missing or locked, enx-api still starts with AI features off.
if [ -z "${SENTENCE_TRANSLATE_PROVIDER:-}" ] && ! grep -qs '^SENTENCE_TRANSLATE_PROVIDER=.' "${enx_api_dotenv:-.env}"; then
  enx_ai_key=""
  if command -v rbw >/dev/null 2>&1 && rbw unlocked >/dev/null 2>&1; then
    enx_ai_key="$(rbw get deepseek/enx/homelab/api/key 2>/dev/null || true)"
  fi
  if [ -n "$enx_ai_key" ]; then
    export SENTENCE_TRANSLATE_PROVIDER=deepseek DEEPSEEK_API_KEY="$enx_ai_key"
    echo "🔑 AI provider: deepseek (key from rbw deepseek/enx/homelab/api/key)"
  else
    echo "⚠️  No AI provider: set SENTENCE_TRANSLATE_PROVIDER, or run 'rbw unlock' and restart. AI features answer 502."
  fi
  unset enx_ai_key
fi
