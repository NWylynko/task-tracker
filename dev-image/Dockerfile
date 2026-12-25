# The image agents work in and CI runs in: ADM's coding image with the tools the checks need. It is
# public. Build it from the repository's root, then test it:
#
#   docker build -t task-tracker-dev dev-image
#   dev-image/smoke-test task-tracker-dev
#
# Nothing goes under ~, /workspace or /var/lib/adm-*: a workspace's volumes hide what the image has there.
FROM ghcr.io/nwylynko/agentic-dev-machines/adm-code:sha-93d2e7aa41bd@sha256:b3d34d0b36e6eb304cb7d52d3c66b677c244b5c156c67bc66b1461768dafe5e7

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

# Déjà vu, which remembers the tests that passed on a commit. Update the version and the checksum
# together: both are in the release's SHA256SUMS on https://github.com/NWylynko/deja-vu/releases.
ARG DEJAVU_VERSION=0.3.0
ARG DEJAVU_SHA256=746072a0d88a9e45ab024add324b6fe20d67c47d5542d3f82c4ccac29faf4e23
ADD --checksum=sha256:${DEJAVU_SHA256} --chmod=755 https://github.com/NWylynko/deja-vu/releases/download/v${DEJAVU_VERSION}/dejavu-linux-x64 /usr/local/bin/dejavu
RUN test "$(dejavu version)" = "$DEJAVU_VERSION"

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
