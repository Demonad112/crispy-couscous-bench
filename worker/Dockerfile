FROM debian:bookworm-slim AS native

ARG POB2_COMMIT=5b1fd93cb70fa032c8ad8643bf7cd9b8d55d55c1

ENV DEBIAN_FRONTEND=noninteractive \
    POB2_DIR=/opt/PathOfBuilding-PoE2 \
    POB2_COMMIT=${POB2_COMMIT} \
    PORT=8080 \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      git \
      luajit \
      lua-zlib \
      lua-dkjson \
      python3 \
    && rm -rf /var/lib/apt/lists/*

# One PoB2 pin for every native op, matching the browser WASM manifest (ADR-0001).
RUN mkdir -p "${POB2_DIR}" && \
    cd "${POB2_DIR}" && \
    git init -q && \
    git remote add origin https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2.git && \
    git fetch --depth 1 origin "${POB2_COMMIT}" && \
    git checkout -q FETCH_HEAD && \
    git rev-parse HEAD > "${POB2_DIR}/.pob2_commit"

WORKDIR /app
COPY transpile_pob2.py /app/transpile_pob2.py
RUN python3 /app/transpile_pob2.py "${POB2_DIR}"

# Fail the build if any transpiled file is not valid LuaJIT syntax (the transpiler is regex-based).
# sha1/lua53_ops.lua is a Lua 5.3-only fallback that the sha1 lib never loads under LuaJIT.
RUN find "${POB2_DIR}/src" "${POB2_DIR}/runtime/lua" \
      -name '*.lua' ! -path '*/sha1/lua53_ops.lua' -print0 2>/dev/null | \
    xargs -0 -n1 sh -c 'luajit -bl "$0" > /dev/null || { echo "LuaJIT compile failed: $0" >&2; exit 1; }'

COPY autoconfig_engine.lua /app/autoconfig_engine.lua
COPY headless_calc.lua /app/headless_calc.lua
COPY server.py workbench_request.py workbench.lua warmup_build.xml /app/
RUN for f in /app/*.lua; do luajit -bl "$f" > /dev/null || exit 1; done

EXPOSE 8080

CMD ["python3", "/app/server.py"]

FROM native AS lambda
COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:1.1.0@sha256:9d6b29a45b14a4a70f88d53c68b6d5bab1b22d75baca733958fee59308c509b8 /lambda-adapter /opt/extensions/lambda-adapter
ENV AWS_LWA_PORT=8080 \
    AWS_LWA_READINESS_CHECK_PORT=8080 \
    AWS_LWA_READINESS_CHECK_PATH=/readyz \
    AWS_LWA_READINESS_CHECK_HEALTHY_STATUS=200 \
    AWS_LWA_READINESS_CHECK_TIMEOUT_SECONDS=8 \
    POB2_LAMBDA=1 \
    HOME=/tmp \
    TMPDIR=/tmp \
    ALLOWED_ORIGIN=https://demonad112.github.io \
    WARMUP=0 \
    BOOT_TIMEOUT=25 \
    CALC_TIMEOUT=55 \
    LOCK_TIMEOUT=5

FROM native AS standalone
