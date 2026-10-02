#!/bin/sh
# Blocks commits that stage a secret. Run by .husky/pre-commit.
# Uses a local gitleaks binary when present, otherwise the Docker image.
set -e
if command -v gitleaks >/dev/null 2>&1; then
  exec gitleaks git --pre-commit --staged --config .gitleaks.toml --redact --no-banner .
fi
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  root=$(git rev-parse --show-toplevel)
  case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) root=$(cygpath -w "$root") ;; esac
  MSYS_NO_PATHCONV=1 exec docker run --rm -v "$root:/repo" -w /repo zricethezav/gitleaks:latest \
    git --pre-commit --staged --config /repo/.gitleaks.toml --redact --no-banner /repo
fi
echo "pre-commit: gitleaks unavailable (no binary, Docker not running) — refusing to commit." >&2
echo "Install gitleaks or start Docker. Bypassing this hook is not allowed (brief §2)." >&2
exit 1
