#!/usr/bin/env python3
"""Static engineering quality auditor for Archify HTML atlas JSON sources.

Zero external dependencies (Python 3.9+ stdlib only).

Checks:
1. Lens translation completeness (`meta.translations["viewer.kind.<type>"]`)
2. Process card contract hygiene (no single-item "以及" compound sentences,
   no directional boilerplate like "送往/汇入/送入" in outputs)
3. Stage header double-numbering (`stages[].label` leading digits)
4. Cross-diagram `drilldowns` `#focus=<id>` target validity & bidirectionality
5. Optional `--pair <before.json> <after.json>` zero-omission & (stage, row) alignment
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

OUTPUT_NOISE_RE = re.compile(r"(送往|汇入|送入|传入|交回给|流向)\s*\S+")
STAGE_PREFIX_RE = re.compile(r"^\s*(0?\d+)\s*[/·.、:\-]")


def load_diagrams(directory: Path) -> dict[str, dict[str, Any]]:
    diagrams: dict[str, dict[str, Any]] = {}
    for path in sorted(directory.glob("*.json")):
        # Skip Archify build receipts (*.delivery.json, *.finalize*.json, *.browser-check.json)
        if any(
            path.name.endswith(suffix)
            for suffix in (
                ".delivery.json",
                ".finalize.json",
                ".finalize-summary.json",
                ".browser-check.json",
            )
        ):
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except Exception as exc:
            print(f"[ERROR] Failed to parse {path.name}: {exc}", file=sys.stderr)
            continue
        if isinstance(data, dict) and "diagram_type" in data:
            diagrams[path.name] = data
    return diagrams


def iter_items(data: dict[str, Any]) -> list[dict[str, Any]]:
    items = data.get("nodes") or data.get("components") or []
    return [x for x in items if isinstance(x, dict)]


def audit_single(name: str, data: dict[str, Any]) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    meta = data.get("meta") or {}
    translations = meta.get("translations") or {}
    items = iter_items(data)

    # 1. Lens translations check
    used_types = sorted({str(it.get("type")) for it in items if it.get("type")})
    missing_lens = [
        f"viewer.kind.{t}" for t in used_types if f"viewer.kind.{t}" not in translations
    ]
    if missing_lens:
        errors.append(
            f"[{name}] Missing meta.translations for lens labels: {', '.join(missing_lens)}"
        )

    # 2. Stage header double-numbering check
    for idx, st in enumerate(data.get("stages") or []):
        label = (st or {}).get("label", "") if isinstance(st, dict) else ""
        if STAGE_PREFIX_RE.match(label):
            warnings.append(
                f"[{name}] stages[{idx}].label='{label}' has manual numeric prefix (risk of double numbering)"
            )

    # 3. Process card hygiene
    for it in items:
        nid = it.get("id", "<unknown>")
        proc = it.get("process")
        if not isinstance(proc, dict):
            continue
        inputs = proc.get("inputs") or []
        outputs = proc.get("outputs") or []
        if len(inputs) == 1 and isinstance(inputs[0], str) and "以及" in inputs[0]:
            warnings.append(
                f"[{name}#{nid}] Single-item inputs contains '以及' (split into multiple <li> items): {inputs[0][:60]}"
            )
        if len(outputs) == 1 and isinstance(outputs[0], str) and "以及" in outputs[0]:
            warnings.append(
                f"[{name}#{nid}] Single-item outputs contains '以及' (split into multiple <li> items): {outputs[0][:60]}"
            )
        for out in outputs:
            if isinstance(out, str) and OUTPUT_NOISE_RE.search(out):
                warnings.append(
                    f"[{name}#{nid}] Output contains directional boilerplate ('送往/汇入/送入...'): {out[:60]}"
                )

    return errors, warnings


def audit_drilldowns(diagrams: dict[str, dict[str, Any]]) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []

    # Map output html basename -> (json_name, set_of_ids)
    html_to_info: dict[str, tuple[str, set[str]]] = {}
    json_to_html: dict[str, str] = {}
    for jname, data in diagrams.items():
        out = Path((data.get("meta") or {}).get("output") or jname.replace(".json", ".html")).name
        ids = {str(it.get("id")) for it in iter_items(data) if it.get("id")}
        html_to_info[out] = (jname, ids)
        json_to_html[jname] = out

    edges: set[tuple[str, str]] = set()
    for jname, data in diagrams.items():
        src_html = json_to_html[jname]
        for it in iter_items(data):
            nid = it.get("id", "<unknown>")
            for dd in it.get("drilldowns") or []:
                href = (dd or {}).get("href", "") if isinstance(dd, dict) else ""
                if not href or href.startswith("http"):
                    continue
                target_file, _, frag = href.partition("#")
                target_base = Path(target_file).name
                if target_base not in html_to_info:
                    errors.append(
                        f"[{jname}#{nid}] Drilldown target '{target_base}' not found in atlas directory"
                    )
                    continue
                edges.add((src_html, target_base))
                if frag.startswith("focus="):
                    focus_id = frag[len("focus=") :]
                    _, target_ids = html_to_info[target_base]
                    if focus_id not in target_ids:
                        errors.append(
                            f"[{jname}#{nid}] Broken drilldown anchor '{href}': node '{focus_id}' not in {target_base}"
                        )
                else:
                    warnings.append(
                        f"[{jname}#{nid}] Drilldown '{href}' lacks '#focus=<node_id>' anchor"
                    )

    for src, dst in sorted(edges):
        if src != dst and (dst, src) not in edges:
            warnings.append(
                f"[drilldowns] One-way link only: {src} -> {dst} (no return link from {dst} -> {src})"
            )

    return errors, warnings


def audit_pair(
    before_name: str,
    before_data: dict[str, Any],
    after_name: str,
    after_data: dict[str, Any],
) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []

    b_items = {str(it["id"]): it for it in iter_items(before_data) if "id" in it}
    a_items = {str(it["id"]): it for it in iter_items(after_data) if "id" in it}

    missing = sorted(set(b_items) - set(a_items))
    if missing:
        warnings.append(
            f"[pair {before_name} -> {after_name}] {len(missing)} node ID(s) in 'before' absent in 'after': {', '.join(missing)}"
        )

    if before_data.get("diagram_type") == "dataflow" and after_data.get("diagram_type") == "dataflow":
        for nid in sorted(set(b_items) & set(a_items)):
            b_pos = (b_items[nid].get("stage"), b_items[nid].get("row"))
            a_pos = (a_items[nid].get("stage"), a_items[nid].get("row"))
            if b_pos != a_pos:
                errors.append(
                    f"[pair {before_name} -> {after_name}] Node '{nid}' drifted from (stage,row)={b_pos} to {a_pos}"
                )

    return errors, warnings


def main() -> int:
    parser = argparse.ArgumentParser(description="Audit Archify atlas JSON files against engineering atlas standards.")
    parser.add_argument("--dir", required=True, help="Directory containing Archify diagram JSON files")
    parser.add_argument(
        "--pair",
        nargs=2,
        action="append",
        metavar=("BEFORE_JSON", "AFTER_JSON"),
        default=[],
        help="Optional before/after JSON pair (filenames in --dir) to check zero-omission & alignment",
    )
    parser.add_argument(
        "--strict",
        action="store_true",
        help="Treat warnings as non-zero exit failures",
    )
    args = parser.parse_args()

    directory = Path(args.dir).resolve()
    if not directory.is_dir():
        print(f"[ERROR] Directory not found: {directory}", file=sys.stderr)
        return 2

    diagrams = load_diagrams(directory)
    if not diagrams:
        print(f"[ERROR] No Archify diagram JSON files found in {directory}", file=sys.stderr)
        return 2

    all_errors: list[str] = []
    all_warnings: list[str] = []

    for name, data in diagrams.items():
        errs, warns = audit_single(name, data)
        all_errors.extend(errs)
        all_warnings.extend(warns)

    errs, warns = audit_drilldowns(diagrams)
    all_errors.extend(errs)
    all_warnings.extend(warns)

    for before_name, after_name in args.pair:
        if before_name not in diagrams or after_name not in diagrams:
            all_errors.append(f"[pair] Cannot find both '{before_name}' and '{after_name}' in {directory}")
            continue
        errs, warns = audit_pair(before_name, diagrams[before_name], after_name, diagrams[after_name])
        all_errors.extend(errs)
        all_warnings.extend(warns)

    print(f"Audited {len(diagrams)} diagram(s) in {directory}:")
    for name in diagrams:
        print(f"  - {name} ({diagrams[name].get('diagram_type')})")

    if all_errors:
        print(f"\nERRORS ({len(all_errors)}):")
        for e in all_errors:
            print(f"  [ERROR] {e}")
    if all_warnings:
        print(f"\nWARNINGS ({len(all_warnings)}):")
        for w in all_warnings:
            print(f"  [WARN]  {w}")
    if not all_errors and not all_warnings:
        print("\nALL CHECKS PASSED (0 errors, 0 warnings).")

    if all_errors or (args.strict and all_warnings):
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
