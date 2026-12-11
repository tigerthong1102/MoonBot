ARG BASE_IMAGE=ghcr.io/tigerthong1102/moonbot:latest
FROM ${BASE_IMAGE}
USER root
ARG ENGINES="@openai/codex"
RUN case "$ENGINES" in *@anthropic-ai/claude-*|*@cursor/sdk*) echo "Install the Claude CLI and Cursor SDK separately at runtime" >&2; exit 1 ;; esac \
  && if [ -n "$ENGINES" ]; then npm install -g $ENGINES; fi
USER maus
