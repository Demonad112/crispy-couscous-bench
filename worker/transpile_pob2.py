#!/usr/bin/env python3
"""
Transpiles Pluto-dialect syntax extensions (+=, -=, ..=, ?., ?.[], |a|->b, continue)
in /opt/PathOfBuilding-PoE2/src and runtime/lua to standard LuaJIT 2.1 syntax at Docker build time.
"""
import os
import re
import sys

POB2_ROOT = sys.argv[1] if len(sys.argv) > 1 else "/opt/PathOfBuilding-PoE2"


def rewrite_continue_statements(text: str) -> str:
    lines = text.splitlines(keepends=True)
    cont_indices = []
    for i, ln in enumerate(lines):
        code = ln.split("--", 1)[0]
        if re.search(r'(?:^[ \t]*|\b(?:then|else|do)[ \t]+)continue(?=[ \t]*(?:\bend\b|$))', code):
            if not re.search(r'[\.:]continue\b|\bcontinue\s*=|\blocal\s+continue\b', code):
                cont_indices.append(i)
    if not cont_indices:
        return text

    label_id = 0
    loop_labels = {}
    for ci in cont_indices:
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

    for end_idx in sorted(loop_labels.keys(), reverse=True):
        lbl = loop_labels[end_idx]
        indent = lines[end_idx][: len(lines[end_idx]) - len(lines[end_idx].lstrip("\t "))]
        lines.insert(end_idx, f"{indent}\t::{lbl}::\n")

    return "".join(lines)


def transpile(text: str) -> str:
    # Pluto source markers are rejected by standard LuaJIT.
    text = re.sub(r"\A#@", "--#@", text)
    text = re.sub(
        r'\|([^|\n]*)\|\s*->\s*([^\n}]+)',
        lambda m: f"function({m.group(1).strip()}) return {m.group(2).strip()} end",
        text,
    )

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

    text = re.sub(r'\b([A-Za-z_][\w\.]*)\?\.([A-Za-z_]\w*)', r'(\1 and \1.\2)', text)

    lines = text.splitlines(keepends=True)
    new_lines = []
    comp_rx = re.compile(r'^([ \t]*)([A-Za-z_][\w\.]*(?:\[[^\]]+\])?)\s*(\+=|-=|\.\.=)\s*(.+?)(\r?\n?)$')
    inline_comp_rx = re.compile(r'\b([A-Za-z_][\w\.]*)\s*(\+=|-=|\.\.=)\s*([^;\n]+?)(?=\s+(?:elseif|else|end)\b|\s*$)')

    for line in lines:
        if line.lstrip().startswith("--"):
            new_lines.append(line)
            continue
        m = comp_rx.match(line)
        if m:
            indent, lhs, op, rhs, nl = m.groups()
            real_op = op[:-1]
            code_part = rhs
            comment_part = ""
            if "--" in rhs and '"' not in rhs and "'" not in rhs:
                idx = rhs.index("--")
                code_part = rhs[:idx].rstrip()
                comment_part = " " + rhs[idx:]
            new_lines.append(f"{indent}{lhs} = {lhs} {real_op} ({code_part}){comment_part}{nl}")
        elif "+=" in line or "-=" in line or "..=" in line:
            new_lines.append(inline_comp_rx.sub(lambda im: f"{im.group(1)} = {im.group(1)} {im.group(2)[:-1]} ({im.group(3).strip()})", line))
        else:
            new_lines.append(line)

    text = "".join(new_lines)
    if re.search(r'(?m)(?:^[ \t]*|then[ \t]+)continue\b', text):
        text = rewrite_continue_statements(text)
    return text


def main():
    count = 0
    for sub in ("src", "runtime/lua"):
        base_dir = os.path.join(POB2_ROOT, sub)
        if not os.path.isdir(base_dir):
            continue
        for root, _, files in os.walk(base_dir):
            for fn in files:
                if not fn.endswith(".lua"):
                    continue
                path = os.path.join(root, fn)
                with open(path, "r", encoding="utf-8", errors="ignore") as f:
                    orig = f.read()
                updated = transpile(orig)
                if updated != orig:
                    with open(path, "w", encoding="utf-8") as f:
                        f.write(updated)
                    count += 1
    print(f"Transpiled {count} PoB2 Lua files for standard LuaJIT 2.1.")


if __name__ == "__main__":
    main()
