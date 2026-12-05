#!/usr/bin/env python3
"""
Strips PathOfBuilding-PoE2 to headless-required .lua files, transpiles the small
handful of Pluto-dialect syntax extensions (+=, -=, ..=, ?., ?.[], |a|->b, continue)
to standard Lua 5.2, and packages wasm/pob2-data.tar.gz + wasm/pob2-data-manifest.json.
"""
import os
import re
import sys
import json
import time
import tarfile
import hashlib
import subprocess
from io import BytesIO

POB2_ROOT = sys.argv[1] if len(sys.argv) > 1 else "work/PathOfBuilding-PoE2"
OUT_DIR = sys.argv[2] if len(sys.argv) > 2 else "work/POB2-workbench/wasm"

# Files known to be Lua 5.3-only (never loaded on Lua 5.2)
SKIP_FILES = {"runtime/lua/sha1/lua53_ops.lua"}


def transpile_pluto_to_lua52(text: str, rel_path: str) -> str:
    """Surgical, deterministic transpilation of Pluto syntax extensions to Lua 5.2."""
    # 1. Short lambdas: |args| -> expr  (single-line, e.g. CalcOffence.lua)
    text = re.sub(
        r'\|([^|\n]*)\|\s*->\s*([^\n}]+)',
        lambda m: f"function({m.group(1).strip()}) return {m.group(2).strip()} end",
        text,
    )

    # 2. Safe index: Ident?.[expr] -> (Ident and Ident[expr]) with balanced brackets
    while True:
        m = re.search(r'\b([A-Za-z_][\w\.]*)\?\.\[', text)
        if not m:
            break
        base = m.group(1)
        start_idx = m.end()
        depth = 1
        pos = start_idx
        while pos < len(text) and depth > 0:
            if text[pos] == '[':
                depth += 1
            elif text[pos] == ']':
                depth -= 1
            pos += 1
        idx_expr = text[start_idx : pos - 1]
        text = text[: m.start()] + f"({base} and {base}[{idx_expr}])" + text[pos:]

    # 3. Safe field access: a.b?.c -> (a.b and a.b.c)
    def repl_safe_field(m):
        base = m.group(1)
        fld = m.group(2)
        return f"({base} and {base}.{fld})"

    text = re.sub(r'\b([A-Za-z_][\w\.]*)\?\.([A-Za-z_]\w*)', repl_safe_field, text)

    # 4. Compound assignment: +=, -=, ..= (outside comments)
    lines = text.splitlines(keepends=True)
    new_lines = []
    comp_rx = re.compile(r'^([ \t]*)([A-Za-z_][\w\.]*(?:\[[^\]]+\])?)\s*(\+=|-=|\.\.=)\s*(.+?)(\r?\n?)$')
    inline_comp_rx = re.compile(r'\b([A-Za-z_][\w\.]*)\s*(\+=|-=|\.\.=)\s*([^;\n]+?)(?=\s+(?:elseif|else|end)\b|\s*$)')

    for line in lines:
        stripped = line.lstrip()
        if stripped.startswith("--"):
            new_lines.append(line)
            continue
        m = comp_rx.match(line)
        if m:
            indent, lhs, op, rhs, nl = m.groups()
            real_op = op[:-1]
            # Handle trailing comment safely
            code_part = rhs
            comment_part = ""
            if "--" in rhs and '"' not in rhs and "'" not in rhs:
                idx = rhs.index("--")
                code_part = rhs[:idx].rstrip()
                comment_part = " " + rhs[idx:]
            new_lines.append(f"{indent}{lhs} = {lhs} {real_op} ({code_part}){comment_part}{nl}")
        elif "+=" in line or "-=" in line or "..=" in line:
            # Handle inline if ... then x += 1 elseif ... then x -= 1 end
            def repl_inline(im):
                lhs, op, rhs = im.group(1), im.group(2)[:-1], im.group(3).strip()
                return f"{lhs} = {lhs} {op} ({rhs})"
            new_lines.append(inline_comp_rx.sub(repl_inline, line))
        else:
            new_lines.append(line)

    text = "".join(new_lines)

    # 5. 'continue' statement -> Lua 5.2 goto (using indentation-matched enclosing loop end)
    if re.search(r'(?m)(?:^[ \t]*|then[ \t]+)continue\b', text):
        text = rewrite_continue_statements(text)

    return text


def rewrite_continue_statements(text: str) -> str:
    """Replace `continue` inside loops with Lua 5.2 `goto __pob2_cont_N` + label before loop `end`."""
    lines = text.splitlines(keepends=True)
    # Find all lines containing standalone `continue` (not in comment or string)
    cont_indices = []
    for i, ln in enumerate(lines):
        code = ln.split("--", 1)[0]
        if re.search(r'(?:^[ \t]*|\b(?:then|else|do)[ \t]+)continue(?=[ \t]*(?:\bend\b|$))', code):
            if not re.search(r'[\.:]continue\b|\bcontinue\s*=|\blocal\s+continue\b', code):
                cont_indices.append(i)

    if not cont_indices:
        return text

    label_id = 0
    # Track which loop-end lines need a label
    loop_labels = {}  # end_line_idx -> label_name

    for ci in cont_indices:
        # Walk backwards to find the nearest enclosing `for ... do` or `while ... do`
        # using indentation of `for`/`while` vs matching `end`
        cur_indent = len(lines[ci]) - len(lines[ci].lstrip("\t "))
        loop_start = None
        for j in range(ci - 1, -1, -1):
            l_code = lines[j].split("--", 1)[0].rstrip()
            l_strip = l_code.lstrip("\t ")
            l_ind = len(l_code) - len(l_strip)
            if l_ind < cur_indent and re.match(r'^(for|while)\b.*\bdo\b', l_strip):
                loop_start = j
                loop_indent = lines[j][:l_ind]
                break
        if loop_start is None:
            continue

        # Walk forward from loop_start to find matching `end` at exact same indentation
        loop_end = None
        for k in range(ci + 1, len(lines)):
            if lines[k].startswith(loop_indent + "end") and (
                len(lines[k]) == len(loop_indent) + 3 or lines[k][len(loop_indent) + 3] in " \t\r\n-"
            ):
                loop_end = k
                break
        if loop_end is None:
            continue

        if loop_end not in loop_labels:
            label_id += 1
            loop_labels[loop_end] = f"__pob2_cont_{label_id}"
        lbl = loop_labels[loop_end]
        lines[ci] = re.sub(r'\bcontinue\b', f"goto {lbl}", lines[ci], count=1)

    # Insert labels right before each marked loop_end (in reverse order so indices stay valid)
    for end_idx in sorted(loop_labels.keys(), reverse=True):
        lbl = loop_labels[end_idx]
        indent = lines[end_idx][: len(lines[end_idx]) - len(lines[end_idx].lstrip("\t "))]
        lines.insert(end_idx, f"{indent}\t::{lbl}::\n")

    return "".join(lines)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    out_tar = os.path.join(OUT_DIR, "pob2-data.tar.gz")
    out_manifest = os.path.join(OUT_DIR, "pob2-data-manifest.json")

    commit = subprocess.check_output(["git", "-C", POB2_ROOT, "rev-parse", "--short", "HEAD"]).decode().strip()

    files = []
    for base in ["src", "runtime/lua"]:
        bp = os.path.join(POB2_ROOT, base)
        for dp, _, fns in os.walk(bp):
            rel_dp = os.path.relpath(dp, POB2_ROOT)
            if any(seg in rel_dp.split(os.sep) for seg in ["Assets", "Export", "Art", "Fonts"]):
                continue
            for fn in sorted(fns):
                if os.path.splitext(fn)[1].lower() != ".lua":
                    continue
                fp = os.path.join(dp, fn)
                rel = os.path.relpath(fp, POB2_ROOT).replace("\\", "/")
                if rel in SKIP_FILES:
                    continue
                files.append((fp, rel))

    files.sort(key=lambda x: x[1])
    uncomp_bytes = 0
    transpiled_count = 0

    with tarfile.open(out_tar, "w:gz", compresslevel=9) as tf:
        for fp, rel in files:
            raw = open(fp, "rb").read()
            try:
                txt = raw.decode("utf-8")
                new_txt = transpile_pluto_to_lua52(txt, rel)
                if new_txt != txt:
                    transpiled_count += 1
                    raw = new_txt.encode("utf-8")
            except UnicodeDecodeError:
                pass
            uncomp_bytes += len(raw)
            ti = tarfile.TarInfo(name=rel)
            ti.size = len(raw)
            ti.mode = 0o644
            ti.mtime = 0
            tf.addfile(ti, BytesIO(raw))

    gz_bytes = os.path.getsize(out_tar)
    sha = hashlib.sha256(open(out_tar, "rb").read()).hexdigest()[:16]
    manifest = {
        "version": f"pob2-{commit}-{sha}",
        "pob2Commit": commit,
        "fileCount": len(files),
        "transpiledFiles": transpiled_count,
        "uncompressedBytes": uncomp_bytes,
        "compressedBytes": gz_bytes,
        "bundleFile": "pob2-data.tar.gz",
        "sha256Prefix": sha,
    }
    with open(out_manifest, "w") as f:
        json.dump(manifest, f, indent=2)
    print(f"Packaged {len(files)} files ({transpiled_count} Pluto-transpiled), {uncomp_bytes/1024/1024:.2f} MB -> {gz_bytes/1024/1024:.2f} MB")
    print("Manifest:", json.dumps(manifest))


if __name__ == "__main__":
    main()
