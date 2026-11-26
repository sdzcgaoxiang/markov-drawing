"""Remove PowerPoint no-group locks from ordinary slide elements.

artifact-tool may export ``noGrp="1"`` on shape locks. PowerPoint then disables
the Group command even though the elements remain otherwise editable. This
post-export step changes only slide XML lock attributes and preserves the rest
of the PPTX package.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import tempfile
import zipfile
from pathlib import Path


SLIDE_XML_RE = re.compile(r"^ppt/slides/slide\d+\.xml$")
NO_GROUP_RE = re.compile(rb"""\s+noGrp=(["'])(?:1|true)\1""")


def count_no_group_locks(pptx_path: Path) -> int:
    count = 0
    with zipfile.ZipFile(pptx_path, "r") as archive:
        for name in archive.namelist():
            if SLIDE_XML_RE.match(name):
                count += len(NO_GROUP_RE.findall(archive.read(name)))
    return count


def make_groupable(source: Path, output: Path) -> int:
    output.parent.mkdir(parents=True, exist_ok=True)
    temp_dir = output.parent

    with tempfile.NamedTemporaryFile(
        prefix=f".{output.stem}.",
        suffix=".tmp.pptx",
        dir=temp_dir,
        delete=False,
    ) as temp_file:
        temp_path = Path(temp_file.name)

    removed = 0
    try:
        with (
            zipfile.ZipFile(source, "r") as src,
            zipfile.ZipFile(temp_path, "w") as dst,
        ):
            for info in src.infolist():
                data = src.read(info.filename)
                if SLIDE_XML_RE.match(info.filename):
                    data, substitutions = NO_GROUP_RE.subn(b"", data)
                    removed += substitutions
                dst.writestr(info, data)

        with zipfile.ZipFile(temp_path, "r") as verified:
            bad_entry = verified.testzip()
            if bad_entry is not None:
                raise RuntimeError(f"PPTX ZIP validation failed at {bad_entry}")

        remaining = count_no_group_locks(temp_path)
        if remaining:
            raise RuntimeError(f"{remaining} noGrp locks remain after rewrite")

        os.replace(temp_path, output)
        return removed
    finally:
        if temp_path.exists():
            temp_path.unlink()


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Make ordinary PowerPoint slide elements groupable."
    )
    parser.add_argument("pptx", type=Path)
    parser.add_argument(
        "--output",
        type=Path,
        help="Write a separate PPTX. By default the input is updated in place.",
    )
    parser.add_argument(
        "--check-only",
        action="store_true",
        help="Only verify that no noGrp locks remain; do not modify the file.",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    source = args.pptx.resolve()
    if not source.is_file():
        raise FileNotFoundError(source)

    before = count_no_group_locks(source)
    if args.check_only:
        print(json.dumps({"pptx": str(source), "noGrp_locks": before}, ensure_ascii=False))
        if before:
            raise SystemExit(1)
        return

    output = (args.output or source).resolve()
    removed = make_groupable(source, output)
    after = count_no_group_locks(output)
    print(
        json.dumps(
            {
                "pptx": str(output),
                "removed_noGrp_locks": removed,
                "remaining_noGrp_locks": after,
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
