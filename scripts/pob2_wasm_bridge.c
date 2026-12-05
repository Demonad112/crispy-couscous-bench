#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <unistd.h>
#include <zlib.h>
#include <emscripten.h>

#include "lua.h"
#include "lauxlib.h"
#include "lualib.h"

static lua_State *g_L = NULL;
static char *g_last_error = NULL;
static char *g_last_result = NULL;

static void set_str(char **slot, const char *s) {
    if (*slot) {
        free(*slot);
        *slot = NULL;
    }
    if (s) {
        size_t len = strlen(s);
        *slot = (char *)malloc(len + 1);
        if (*slot) memcpy(*slot, s, len + 1);
    }
}

/* ---------------- LuaJIT-compatible bit.* library ---------------- */
static int32_t check_bit(lua_State *L, int idx) {
    double d = luaL_checknumber(L, idx);
    int64_t i = (int64_t)d;
    return (int32_t)i;
}

static int l_bit_tobit(lua_State *L) {
    lua_pushnumber(L, (lua_Number)check_bit(L, 1));
    return 1;
}

static int l_bit_bnot(lua_State *L) {
    int32_t a = check_bit(L, 1);
    lua_pushnumber(L, (lua_Number)(~a));
    return 1;
}

static int l_bit_band(lua_State *L) {
    int n = lua_gettop(L);
    int32_t r = check_bit(L, 1);
    for (int i = 2; i <= n; i++) r &= check_bit(L, i);
    lua_pushnumber(L, (lua_Number)r);
    return 1;
}

static int l_bit_bor(lua_State *L) {
    int n = lua_gettop(L);
    int32_t r = check_bit(L, 1);
    for (int i = 2; i <= n; i++) r |= check_bit(L, i);
    lua_pushnumber(L, (lua_Number)r);
    return 1;
}

static int l_bit_bxor(lua_State *L) {
    int n = lua_gettop(L);
    int32_t r = check_bit(L, 1);
    for (int i = 2; i <= n; i++) r ^= check_bit(L, i);
    lua_pushnumber(L, (lua_Number)r);
    return 1;
}

static int l_bit_lshift(lua_State *L) {
    uint32_t a = (uint32_t)check_bit(L, 1);
    uint32_t n = (uint32_t)check_bit(L, 2) & 31u;
    lua_pushnumber(L, (lua_Number)(int32_t)(a << n));
    return 1;
}

static int l_bit_rshift(lua_State *L) {
    uint32_t a = (uint32_t)check_bit(L, 1);
    uint32_t n = (uint32_t)check_bit(L, 2) & 31u;
    lua_pushnumber(L, (lua_Number)(int32_t)(a >> n));
    return 1;
}

static int l_bit_arshift(lua_State *L) {
    int32_t a = check_bit(L, 1);
    uint32_t n = (uint32_t)check_bit(L, 2) & 31u;
    lua_pushnumber(L, (lua_Number)(a >> n));
    return 1;
}

static int l_bit_rol(lua_State *L) {
    uint32_t a = (uint32_t)check_bit(L, 1);
    uint32_t n = (uint32_t)check_bit(L, 2) & 31u;
    uint32_t r = n ? ((a << n) | (a >> (32u - n))) : a;
    lua_pushnumber(L, (lua_Number)(int32_t)r);
    return 1;
}

static int l_bit_ror(lua_State *L) {
    uint32_t a = (uint32_t)check_bit(L, 1);
    uint32_t n = (uint32_t)check_bit(L, 2) & 31u;
    uint32_t r = n ? ((a >> n) | (a << (32u - n))) : a;
    lua_pushnumber(L, (lua_Number)(int32_t)r);
    return 1;
}

static int l_bit_bswap(lua_State *L) {
    uint32_t a = (uint32_t)check_bit(L, 1);
    uint32_t r = ((a >> 24) & 0xFFu) | ((a >> 8) & 0xFF00u) |
                 ((a << 8) & 0xFF0000u) | ((a << 24) & 0xFF000000u);
    lua_pushnumber(L, (lua_Number)(int32_t)r);
    return 1;
}

static int l_bit_tohex(lua_State *L) {
    uint32_t a = (uint32_t)check_bit(L, 1);
    int n = lua_isnoneornil(L, 2) ? 8 : (int)luaL_checkinteger(L, 2);
    const char *hexdigits = "0123456789abcdef";
    if (n < 0) {
        n = -n;
        hexdigits = "0123456789ABCDEF";
    }
    if (n > 8) n = 8;
    char buf[9];
    for (int i = n - 1; i >= 0; i--) {
        buf[i] = hexdigits[a & 15u];
        a >>= 4;
    }
    lua_pushlstring(L, buf, (size_t)n);
    return 1;
}

static const luaL_Reg bit_funcs[] = {
    {"tobit",   l_bit_tobit},
    {"bnot",    l_bit_bnot},
    {"band",    l_bit_band},
    {"bor",     l_bit_bor},
    {"bxor",    l_bit_bxor},
    {"lshift",  l_bit_lshift},
    {"rshift",  l_bit_rshift},
    {"arshift", l_bit_arshift},
    {"rol",     l_bit_rol},
    {"ror",     l_bit_ror},
    {"bswap",   l_bit_bswap},
    {"tohex",   l_bit_tohex},
    {NULL, NULL}
};

static int luaopen_bit(lua_State *L) {
    luaL_newlib(L, bit_funcs);
    return 1;
}

/* ---------------- zlib Deflate / Inflate ---------------- */
static int l_deflate(lua_State *L) {
    size_t in_len = 0;
    const char *in_data = luaL_checklstring(L, 1, &in_len);
    int is_gzip = lua_toboolean(L, 2);

    z_stream strm;
    memset(&strm, 0, sizeof(strm));
    int windowBits = is_gzip ? (15 + 16) : 15;
    if (deflateInit2(&strm, Z_DEFAULT_COMPRESSION, Z_DEFLATED, windowBits, 8, Z_DEFAULT_STRATEGY) != Z_OK) {
        lua_pushnil(L);
        lua_pushstring(L, "deflateInit2 failed");
        return 2;
    }

    uLong bound = deflateBound(&strm, (uLong)in_len) + 64;
    unsigned char *out = (unsigned char *)malloc(bound);
    if (!out) {
        deflateEnd(&strm);
        lua_pushnil(L);
        lua_pushstring(L, "Out of memory in Deflate");
        return 2;
    }

    strm.next_in = (Bytef *)in_data;
    strm.avail_in = (uInt)in_len;
    strm.next_out = out;
    strm.avail_out = (uInt)bound;

    int ret = deflate(&strm, Z_FINISH);
    size_t out_len = strm.total_out;
    deflateEnd(&strm);

    if (ret != Z_STREAM_END) {
        free(out);
        lua_pushnil(L);
        lua_pushstring(L, "deflate failed");
        return 2;
    }

    lua_pushlstring(L, (const char *)out, out_len);
    free(out);
    return 1;
}

static int l_inflate(lua_State *L) {
    size_t in_len = 0;
    const char *in_data = luaL_checklstring(L, 1, &in_len);
    if (in_len == 0) {
        lua_pushliteral(L, "");
        return 1;
    }

    z_stream strm;
    memset(&strm, 0, sizeof(strm));
    /* 15 + 32 auto-detects zlib or gzip headers */
    if (inflateInit2(&strm, 15 + 32) != Z_OK) {
        lua_pushnil(L);
        lua_pushstring(L, "inflateInit2 failed");
        return 2;
    }

    size_t cap = in_len * 4 + 1024;
    if (cap < 4096) cap = 4096;
    unsigned char *out = (unsigned char *)malloc(cap);
    if (!out) {
        inflateEnd(&strm);
        lua_pushnil(L);
        lua_pushstring(L, "Out of memory in Inflate");
        return 2;
    }

    strm.next_in = (Bytef *)in_data;
    strm.avail_in = (uInt)in_len;

    int ret = Z_OK;
    while (ret == Z_OK) {
        if (strm.total_out >= cap) {
            cap *= 2;
            unsigned char *tmp = (unsigned char *)realloc(out, cap);
            if (!tmp) {
                free(out);
                inflateEnd(&strm);
                lua_pushnil(L);
                lua_pushstring(L, "Out of memory growing Inflate buffer");
                return 2;
            }
            out = tmp;
        }
        strm.next_out = out + strm.total_out;
        strm.avail_out = (uInt)(cap - strm.total_out);
        ret = inflate(&strm, Z_NO_FLUSH);
    }

    size_t out_len = strm.total_out;
    inflateEnd(&strm);

    if (ret != Z_STREAM_END) {
        free(out);
        lua_pushnil(L);
        lua_pushstring(L, "inflate failed");
        return 2;
    }

    lua_pushlstring(L, (const char *)out, out_len);
    free(out);
    return 1;
}

static int l_get_time(lua_State *L) {
    lua_pushnumber(L, (lua_Number)emscripten_get_now());
    return 1;
}

/* ---------------- Bootstrap Lua shims ---------------- */
static const char *BOOTSTRAP_LUA =
    "arg = arg or {}\n"
    "package.preload['lua-utf8'] = function()\n"
    "  local M = {}\n"
    "  for k, v in pairs(string) do M[k] = v end\n"
    "  M.len = function(s) return #s end\n"
    "  M.next = function(s, i, step)\n"
    "    i = (i or 0) + (step or 1)\n"
    "    if i < 1 or i > #s then return nil end\n"
    "    return i\n"
    "  end\n"
    "  return M\n"
    "end\n"
    "jit = jit or {\n"
    "  opt = { start = function() end },\n"
    "  on = function() end,\n"
    "  off = function() end,\n"
    "  status = function() return false end,\n"
    "  version = 'Lua 5.2.4 WASM',\n"
    "  version_num = 0,\n"
    "}\n"
    "do\n"
    "  local _orig_fmt = string.format\n"
    "  string.format = function(fmt, ...)\n"
    "    local ok, res = pcall(_orig_fmt, fmt, ...)\n"
    "    if ok then return res end\n"
    "    local args = { ... }\n"
    "    local n = select('#', ...)\n"
    "    for i = 1, n do\n"
    "      local v = args[i]\n"
    "      if type(v) == 'number' then\n"
    "        if v ~= v or v == math.huge or v == -math.huge then\n"
    "          args[i] = 0\n"
    "        elseif v > 2147483647 then\n"
    "          args[i] = 2147483647\n"
    "        elseif v < -2147483648 then\n"
    "          args[i] = -2147483648\n"
    "        end\n"
    "      end\n"
    "    end\n"
    "    return _orig_fmt(fmt, unpack(args, 1, n))\n"
    "  end\n"
    "end\n"
;

/* ---------------- Exported WASM API ---------------- */
EMSCRIPTEN_KEEPALIVE
const char *pob2_last_error(void) {
    return g_last_error ? g_last_error : "";
}

EMSCRIPTEN_KEEPALIVE
int pob2_init(const char *pob2_root) {
    if (g_L) {
        lua_close(g_L);
        g_L = NULL;
    }
    set_str(&g_last_error, "");
    set_str(&g_last_result, "");

    const char *root = (pob2_root && pob2_root[0]) ? pob2_root : "/pob2";
    char src_dir[512];
    snprintf(src_dir, sizeof(src_dir), "%s/src", root);
    if (chdir(src_dir) != 0) {
        set_str(&g_last_error, "chdir to PoB2 src directory failed");
        return 1;
    }

    g_L = luaL_newstate();
    if (!g_L) {
        set_str(&g_last_error, "luaL_newstate failed");
        return 1;
    }
    luaL_openlibs(g_L);

    /* Register bit globally and in package.loaded */
    luaL_requiref(g_L, "bit", luaopen_bit, 1);
    lua_pop(g_L, 1);

    /* Configure package.path for PoB2 src + runtime/lua */
    char path_code[1024];
    snprintf(path_code, sizeof(path_code),
        "package.path = '%s/src/?.lua;%s/src/?/init.lua;%s/runtime/lua/?.lua;%s/runtime/lua/?/init.lua;' .. package.path",
        root, root, root, root);
    if (luaL_dostring(g_L, path_code) != LUA_OK) {
        set_str(&g_last_error, lua_tostring(g_L, -1));
        return 1;
    }

    /* Register lua-utf8 preload and jit stub */
    if (luaL_dostring(g_L, BOOTSTRAP_LUA) != LUA_OK) {
        set_str(&g_last_error, lua_tostring(g_L, -1));
        return 1;
    }

    /* Override io.read so HeadlessWrapper never blocks waiting on stdin on error */
    luaL_dostring(g_L, "local _orig_read = io.read; io.read = function() return '' end");

    /* Run HeadlessWrapper.lua */
    if (luaL_dofile(g_L, "HeadlessWrapper.lua") != LUA_OK) {
        set_str(&g_last_error, lua_tostring(g_L, -1));
        return 1;
    }

    /* Verify __mainObject__.promptMsg is nil */
    if (luaL_dostring(g_L, "if __mainObject__ and __mainObject__.promptMsg then error(__mainObject__.promptMsg) end") != LUA_OK) {
        set_str(&g_last_error, lua_tostring(g_L, -1));
        return 1;
    }

    /* Override stub Deflate/Inflate/GetTime defined by _SimpleGraphic.def.lua with real C implementations */
    lua_pushcfunction(g_L, l_deflate);
    lua_setglobal(g_L, "Deflate");
    lua_pushcfunction(g_L, l_inflate);
    lua_setglobal(g_L, "Inflate");
    lua_pushcfunction(g_L, l_get_time);
    lua_setglobal(g_L, "GetTime");

    lua_gc(g_L, LUA_GCCOLLECT, 0);
    return 0;
}

EMSCRIPTEN_KEEPALIVE
const char *pob2_exec(const char *code) {
    set_str(&g_last_error, "");
    set_str(&g_last_result, "");
    if (!g_L) {
        set_str(&g_last_error, "PoB2 WASM engine not initialized");
        return NULL;
    }
    int top = lua_gettop(g_L);
    if (luaL_loadstring(g_L, code) != LUA_OK) {
        set_str(&g_last_error, lua_tostring(g_L, -1));
        lua_settop(g_L, top);
        return NULL;
    }
    if (lua_pcall(g_L, 0, 1, 0) != LUA_OK) {
        set_str(&g_last_error, lua_tostring(g_L, -1));
        lua_settop(g_L, top);
        return NULL;
    }
    if (lua_isstring(g_L, -1)) {
        size_t len = 0;
        const char *res = lua_tolstring(g_L, -1, &len);
        set_str(&g_last_result, res);
    } else {
        set_str(&g_last_result, "");
    }
    lua_settop(g_L, top);
    return g_last_result;
}

EMSCRIPTEN_KEEPALIVE
void pob2_gc(void) {
    if (g_L) lua_gc(g_L, LUA_GCCOLLECT, 0);
}

EMSCRIPTEN_KEEPALIVE
void pob2_destroy(void) {
    if (g_L) {
        lua_close(g_L);
        g_L = NULL;
    }
    set_str(&g_last_error, NULL);
    set_str(&g_last_result, NULL);
}
