# The image agents work in and CI runs in: ADM's coding image with the tools the checks need. It is
# public. Build it from the repository's root, then test it:
#
#   docker build -t task-tracker-dev dev-image
#   dev-image/smoke-test task-tracker-dev
#
# Nothing goes under ~, /workspace or /var/lib/adm-*: a workspace's volumes hide what the image has there.
FROM ghcr.io/nwylynko/agentic-dev-machines/adm-code:sha-7dbb88c79e07@sha256:2161a051c85cc1ba8cc3e13cc9877a465dcbeb6e383253e5634759cd86dd4b76

# tests/unit/versions.test.ts compares these three with the repository's other files.
# Node is ADM's own. This only checks that it is the production image's version.
ARG NODE_VERSION=24.18.0
ARG PNPM_VERSION=10.12.4
# With spaces between them. To update Playwright, first add its new version here and publish that image.
ARG PLAYWRIGHT_VERSIONS="1.66.0"

ENV COREPACK_HOME=/opt/corepack \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright \
    PLAYWRIGHT_SKIP_BROWSER_GC=1

# Both folders belong to node, so that a workspace can add a version that isn't in the image yet.
RUN test "$(node --version)" = "v$NODE_VERSION" \
 && corepack enable pnpm \
 && corepack install --global "pnpm@$PNPM_VERSION" \
 && chown -R node:node "$COREPACK_HOME"

RUN export npm_config_cache=/tmp/npm \
 && for version in $PLAYWRIGHT_VERSIONS; do \
      npx --yes "playwright@$version" install --with-deps --only-shell chromium || exit 1; \
    done \
 && chown -R node:node "$PLAYWRIGHT_BROWSERS_PATH" \
 && rm -rf /tmp/npm /var/lib/apt/lists/*
