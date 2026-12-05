#!/usr/bin/env bash
# Reproducible 1-command build script for the PoB2 In-Browser WASM Lua Engine.
# Usage:
#   ./scripts/build-pob2-wasm.sh [PATH_TO_POB2_REPO]
#
# If PATH_TO_POB2_REPO is omitted, shallow-clones PathOfBuildingCommunity/PathOfBuilding-PoE2
# into .wasm-build-tmp/PathOfBuilding-PoE2. Requires emcc (Emscripten) and python3.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP_DIR="$REPO_ROOT/.wasm-build-tmp"
POB2_DIR="${1:-$TMP_DIR/PathOfBuilding-PoE2}"
LUA_VER="5.2.4"
LUA_DIR="$TMP_DIR/lua-$LUA_VER"

mkdir -p "$TMP_DIR" "$REPO_ROOT/wasm"

if ! command -v emcc >/dev/null 2>&1; then
  echo "Error: emcc not found in PATH. Install and activate Emscripten SDK (emsdk) first:" >&2
  echo "  git clone https://github.com/emscripten-core/emsdk.git && cd emsdk && ./emsdk install latest && ./emsdk activate latest && source ./emsdk_env.sh" >&2
  exit 1
fi

if [ ! -d "$POB2_DIR/src" ]; then
  echo "==> Shallow-cloning PathOfBuildingCommunity/PathOfBuilding-PoE2..."
  git clone --depth 1 https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2.git "$POB2_DIR"
fi

if [ ! -f "$LUA_DIR/src/lapi.c" ]; then
  echo "==> Downloading Lua $LUA_VER..."
  curl -fsSL -o "$TMP_DIR/lua-$LUA_VER.tar.gz" "https://www.lua.org/ftp/lua-$LUA_VER.tar.gz"
  tar -xzmf "$TMP_DIR/lua-$LUA_VER.tar.gz" -C "$TMP_DIR"
fi

echo "==> Compiling Lua $LUA_VER + PoB2 C bridge to WebAssembly..."
LUA_C_FILES=$(ls "$LUA_DIR/src"/*.c | grep -vE '/(lua|luac)\.c$')
emcc -O2 \
  -DLUA_COMPAT_ALL \
  -I"$LUA_DIR/src" \
  $LUA_C_FILES \
  "$REPO_ROOT/scripts/pob2_wasm_bridge.c" \
  -sUSE_ZLIB=1 \
  -sMODULARIZE=1 \
  -sEXPORT_NAME=createPoB2Wasm \
  -sENVIRONMENT=web,worker,node \
  -sALLOW_MEMORY_GROWTH=1 \
  -sINITIAL_MEMORY=67108864 \
  -sMAXIMUM_MEMORY=536870912 \
  -sSTACK_SIZE=4194304 \
  -sFORCE_FILESYSTEM=1 \
  -sEXPORTED_FUNCTIONS='["_pob2_init","_pob2_exec","_pob2_gc","_pob2_destroy","_pob2_last_error","_malloc","_free"]' \
  -sEXPORTED_RUNTIME_METHODS='["FS","ccall","cwrap","UTF8ToString","stringToUTF8","lengthBytesUTF8"]' \
  -o "$REPO_ROOT/wasm/pob2-lua.js"

echo "==> Packaging stripped PathOfBuilding-PoE2 data bundle..."
python3 "$REPO_ROOT/scripts/package_pob2_data.py" "$POB2_DIR" "$REPO_ROOT/wasm"

echo "==> Output assets:"
ls -lh "$REPO_ROOT/wasm/"
echo "Done! Commit wasm/pob2-lua.js, wasm/pob2-lua.wasm, wasm/pob2-data.tar.gz, and wasm/pob2-data-manifest.json."
