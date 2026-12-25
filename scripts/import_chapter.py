#!/usr/bin/env python3
"""Import a raw .txt or .docx chapter into data/chapters/<id>.js and register it in data/manifest.js.

Automatically highlights recurring Arc 10 lore terms using data/glossary.json
(cult, dragon, tongues, sword, kingdom) while preserving original casing and
avoiding nested tags.

Prologues (--number "Пролог" or id containing "prologue") are inserted as the
first chapter of the selected phase/volume, shifting subsequent chapters and
their order numbers forward in data/manifest.js.

Examples:
  python scripts/import_chapter.py path/to/10-47.docx --id 10-47 --volume "Том 47" --phase phase-4 --number "Глава 47"
  python scripts/import_chapter.py path/to/10-prologue4.docx --id 10-prologue4 --volume "Том 47" --phase phase-4 --number "Пролог"
"""
from __future__ import annotations

import argparse
import collections
import json
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MANIFEST_PATH = ROOT / "data" / "manifest.js"
GLOSSARY_PATH = ROOT / "data" / "glossary.json"
CHAPTERS_DIR = ROOT / "data" / "chapters"

DIVIDER_RE = re.compile(r"^[※*△▼─—=-]{3,}$")
EXISTING_TAG_RE = re.compile(r"\{[a-z-]+:[^}]+\}")

W_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
DOCX_SKIP_CONTAINERS = {f"{W_NS}del", f"{W_NS}moveFrom", f"{W_NS}pPr", f"{W_NS}rPr"}


def escape_template_literal(text: str) -> str:
    return text.replace("\\", "\\\\").replace("`", "\\`").replace("${", "\\${")


def normalize_allcaps_title(title: str) -> str:
    if not title or not title.isupper():
        return title
    lower = title.lower()
    for i, ch in enumerate(lower):
        if ch.isalpha():
            return lower[:i] + ch.upper() + lower[i + 1 :]
    return lower


def _parse_w_bool(elem: ET.Element | None) -> bool | None:
    if elem is None:
        return None
    val = elem.attrib.get(f"{W_NS}val")
    if val is None:
        return True
    return val.strip().lower() not in {"0", "false", "off", "none"}


def _load_docx_style_italics(zf: zipfile.ZipFile) -> dict[str, bool]:
    """Resolve italic flags for paragraph/character styles from word/styles.xml."""
    if "word/styles.xml" not in zf.namelist():
        return {}
    root = ET.fromstring(zf.read("word/styles.xml"))
    direct: dict[str, bool | None] = {}
    parents: dict[str, str] = {}
    for style in root.findall(f"{W_NS}style"):
        style_id = style.attrib.get(f"{W_NS}styleId")
        if not style_id:
            continue
        rpr = style.find(f"{W_NS}rPr")
        direct[style_id] = _parse_w_bool(rpr.find(f"{W_NS}i")) if rpr is not None else None
        based_on = style.find(f"{W_NS}basedOn")
        if based_on is not None:
            parent_id = based_on.attrib.get(f"{W_NS}val")
            if parent_id:
                parents[style_id] = parent_id

    resolved: dict[str, bool] = {}

    def resolve(sid: str, seen: set[str]) -> bool:
        if sid in resolved:
            return resolved[sid]
        if sid in seen:
            return False
        seen.add(sid)
        val = direct.get(sid)
        if val is not None:
            resolved[sid] = val
            return val
        parent = parents.get(sid)
        result = resolve(parent, seen) if parent else False
        resolved[sid] = result
        return result

    for sid in direct:
        resolve(sid, set())
    return resolved


def _iter_docx_paragraphs(container: ET.Element) -> list[ET.Element]:
    paragraphs: list[ET.Element] = []
    for child in container:
        tag = child.tag
        if tag == f"{W_NS}p":
            paragraphs.append(child)
        elif tag in {f"{W_NS}sdt", f"{W_NS}sdtContent", f"{W_NS}tbl", f"{W_NS}tr", f"{W_NS}tc"}:
            paragraphs.extend(_iter_docx_paragraphs(child))
    return paragraphs


def _iter_paragraph_runs(node: ET.Element) -> list[ET.Element]:
    runs: list[ET.Element] = []
    for child in node:
        if child.tag in DOCX_SKIP_CONTAINERS:
            continue
        if child.tag == f"{W_NS}r":
            runs.append(child)
        else:
            runs.extend(_iter_paragraph_runs(child))
    return runs


def _format_italic_segments(segments: list[tuple[str, bool]]) -> tuple[str, str]:
    """Return (plain_text, markdown_formatted_text) for a single line's run segments."""
    merged: list[tuple[str, bool]] = []
    for text, is_italic in segments:
        if not text:
            continue
        if merged and merged[-1][1] == is_italic:
            merged[-1] = (merged[-1][0] + text, is_italic)
        else:
            merged.append((text, is_italic))

    plain = "".join(t for t, _ in merged).strip()
    if not plain:
        return "", ""

    # Preserve dividers, directives, and text that already contains literal '*' as plain text
    if DIVIDER_RE.match(plain) or plain.startswith(("@", ":::", "![", "> ")) or "*" in plain:
        return plain, plain

    has_italic = any(is_it and t.strip() for t, is_it in merged)
    if not has_italic:
        return plain, plain

    all_nonspace_italic = all(is_it for t, is_it in merged if t.strip())
    if all_nonspace_italic:
        return plain, f"@italic {plain}"

    parts: list[str] = []
    for text, is_italic in merged:
        if is_italic and text.strip():
            lead_len = len(text) - len(text.lstrip())
            trail_len = len(text) - len(text.rstrip())
            lead = text[:lead_len]
            trail = text[len(text) - trail_len :] if trail_len else ""
            core = text.strip()
            parts.append(f"{lead}*{core}*{trail}")
        else:
            parts.append(text)
    formatted = "".join(parts).strip()
    return plain, formatted


def read_docx_lines(path: Path) -> list[tuple[str, str]]:
    """Read paragraphs from a .docx file as (plain_line, formatted_line) pairs."""
    try:
        zf = zipfile.ZipFile(path)
    except zipfile.BadZipFile as exc:
        raise SystemExit(f"Invalid .docx file (not a valid ZIP archive): {path}") from exc

    with zf:
        if "word/document.xml" not in zf.namelist():
            raise SystemExit(f"Invalid .docx file (missing word/document.xml): {path}")
        style_italics = _load_docx_style_italics(zf)
        doc_root = ET.fromstring(zf.read("word/document.xml"))

    body = doc_root.find(f"{W_NS}body")
    if body is None:
        return []

    lines: list[tuple[str, str]] = []
    for para in _iter_docx_paragraphs(body):
        ppr = para.find(f"{W_NS}pPr")
        p_style_el = ppr.find(f"{W_NS}pStyle") if ppr is not None else None
        p_style = p_style_el.attrib.get(f"{W_NS}val") if p_style_el is not None else None
        para_italic = style_italics.get(p_style, False) if p_style else False

        line_segments: list[list[tuple[str, bool]]] = [[]]
        for run in _iter_paragraph_runs(para):
            rpr = run.find(f"{W_NS}rPr")
            direct_italic = _parse_w_bool(rpr.find(f"{W_NS}i")) if rpr is not None else None
            if direct_italic is not None:
                run_italic = direct_italic
            else:
                r_style_el = rpr.find(f"{W_NS}rStyle") if rpr is not None else None
                r_style = r_style_el.attrib.get(f"{W_NS}val") if r_style_el is not None else None
                run_italic = style_italics.get(r_style, para_italic) if r_style else para_italic

            for child in run:
                tag = child.tag
                if tag == f"{W_NS}t":
                    if child.text:
                        line_segments[-1].append((child.text, run_italic))
                elif tag == f"{W_NS}tab":
                    line_segments[-1].append((" ", run_italic))
                elif tag == f"{W_NS}noBreakHyphen":
                    line_segments[-1].append(("-", run_italic))
                elif tag in {f"{W_NS}br", f"{W_NS}cr"}:
                    line_segments.append([])

        for segs in line_segments:
            lines.append(_format_italic_segments(segs))

    return lines


def read_source_lines(path: Path) -> list[tuple[str, str]]:
    if not path.exists():
        raise SystemExit(f"Source file not found: {path}")
    if path.suffix.lower() == ".docx":
        return read_docx_lines(path)
    raw_text = path.read_text(encoding="utf-8-sig")
    return [(l.strip(), l.strip()) for l in raw_text.replace("\r\n", "\n").splitlines()]


def load_glossary() -> list[tuple[str, re.Pattern[str]]]:
    if not GLOSSARY_PATH.exists():
        return []
    data = json.loads(GLOSSARY_PATH.read_text(encoding="utf-8"))
    compiled: list[tuple[str, re.Pattern[str]]] = []
    for rule in data.get("rules", []):
        tag = rule["tag"]
        for pat in rule.get("patterns", []):
            # Use Cyrillic/word boundary guards so partial words are never matched
            regex = re.compile(rf"(?<![А-Яа-яЁёA-Za-z0-9_])(?:{pat})(?![А-Яа-яЁёA-Za-z0-9_])", re.IGNORECASE)
            compiled.append((tag, regex))
    return compiled


def apply_glossary(text: str, rules: list[tuple[str, re.Pattern[str]]]) -> tuple[str, collections.Counter]:
    counts: collections.Counter = collections.Counter()
    if not rules:
        return text, counts

    def highlight_plain_segment(segment: str) -> str:
        # Iteratively highlight without touching already-tagged spans
        for tag, regex in rules:
            parts = EXISTING_TAG_RE.split(segment)
            tags = EXISTING_TAG_RE.findall(segment)
            new_parts = []
            for part in parts:
                def _repl(m: re.Match[str]) -> str:
                    counts[tag] += 1
                    return f"{{{tag}:{m.group(0)}}}"
                new_parts.append(regex.sub(_repl, part))
            rebuilt = []
            for idx, part in enumerate(new_parts):
                rebuilt.append(part)
                if idx < len(tags):
                    rebuilt.append(tags[idx])
            segment = "".join(rebuilt)
        return segment

    out_lines = []
    for line in text.splitlines():
        stripped = line.strip()
        # Highlight text inside @italic paragraphs while preserving the directive prefix
        if stripped.startswith("@italic "):
            out_lines.append("@italic " + highlight_plain_segment(stripped[len("@italic ") :]))
        # Don't alter other directives, dividers, or image URLs
        elif not stripped or stripped == "---" or stripped.startswith(("@", ":::", "![")):
            out_lines.append(line)
        else:
            out_lines.append(highlight_plain_segment(line))
    return "\n".join(out_lines), counts


def parse_chapter_lines(lines: list[tuple[str, str]], location: str = "") -> tuple[str, str, str]:
    idx = 0
    while idx < len(lines) and not lines[idx][0]:
        idx += 1

    if idx < len(lines) and re.match(r"^АРКА\s+\d+", lines[idx][0], re.I):
        idx += 1

    header_title = normalize_allcaps_title(lines[idx][0].strip()) if idx < len(lines) else ""
    idx += 1

    kanji = lines[idx][0].strip() if idx < len(lines) else ""
    idx += 1

    body_blocks: list[str] = []
    if location:
        body_blocks.append(f"@location {location.strip()}")

    for plain, formatted in lines[idx:]:
        if not plain:
            continue
        if DIVIDER_RE.match(plain):
            if body_blocks and not body_blocks[-1].startswith("@location"):
                body_blocks.append("---")
            continue
        body_blocks.append(formatted)

    return header_title, kanji, "\n\n".join(body_blocks)


def parse_raw_txt(raw_text: str, location: str = "") -> tuple[str, str, str]:
    lines = [(l.strip(), l.strip()) for l in raw_text.replace("\r\n", "\n").splitlines()]
    return parse_chapter_lines(lines, location=location)


def is_prologue_chapter(number: str, chapter_id: str) -> bool:
    return number.strip().lower().startswith("пролог") or "prologue" in chapter_id.lower()


def find_prologue_insert_index(manifest: dict, phase_id: str, volume: str) -> int:
    """Return the index in manifest['chapters'] where a prologue for phase_id/volume belongs."""
    chapters = manifest.get("chapters", [])

    # 1. Before the first existing chapter of the same phase
    for idx, ch in enumerate(chapters):
        if ch.get("phaseId") == phase_id:
            return idx

    # 2. Fallback: before the first existing chapter of the same volume
    for idx, ch in enumerate(chapters):
        if ch.get("volume") == volume:
            return idx

    # 3. Phase has no chapters yet: insert before the first chapter of any later phase
    phase_ids = [p["id"] for p in manifest.get("phases", [])]
    if phase_id in phase_ids:
        later_phases = set(phase_ids[phase_ids.index(phase_id) + 1 :])
        for idx, ch in enumerate(chapters):
            if ch.get("phaseId") in later_phases:
                return idx

    # 4. Otherwise append as the first chapter of the newest phase
    return len(chapters)


def load_manifest() -> dict:
    raw = MANIFEST_PATH.read_text(encoding="utf-8")
    m = re.search(r"window\.REZERO_MANIFEST\s*=\s*(\{.*\})\s*;", raw, re.S)
    if not m:
        raise SystemExit(f"Cannot parse {MANIFEST_PATH}")
    return json.loads(m.group(1))


def save_manifest(manifest: dict) -> None:
    content = (
        "// Single source of truth for Re:Zero Arc 10 catalog (works on both https:// and file:///)\n"
        "window.REZERO_MANIFEST = "
        + json.dumps(manifest, ensure_ascii=False, indent=2)
        + ";\n"
    )
    MANIFEST_PATH.write_text(content, encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Import raw .txt or .docx chapter into data/chapters/<id>.js + data/manifest.js"
    )
    parser.add_argument("source_file", type=Path, help="Path to source .txt or .docx file")
    parser.add_argument("--id", required=True, help="Chapter slug ID, e.g. 10-47 or 10-prologue4")
    parser.add_argument("--number", required=True, help="Display number, e.g. 'Глава 47' or 'Пролог'")
    parser.add_argument("--volume", required=True, help="Volume label, e.g. 'Том 47'")
    parser.add_argument("--phase", required=True, help="Phase ID from manifest.js, e.g. phase-4")
    parser.add_argument("--title", default="", help="Override chapter title (defaults to title line of source)")
    parser.add_argument("--kanji", default="", help="Override kanji title (defaults to kanji line of source)")
    parser.add_argument("--location", default="", help="Optional opening @location tag")
    parser.add_argument("--no-glossary", action="store_true", help="Disable automatic term highlighting from data/glossary.json")
    parser.add_argument("--dry-run", action="store_true", help="Preview parsed metadata, insertion position, and highlights without writing files")
    args = parser.parse_args()

    source_lines = read_source_lines(args.source_file)
    parsed_title, parsed_kanji, md_body = parse_chapter_lines(
        source_lines,
        location=args.location,
    )
    header_title = args.title or parsed_title
    kanji = args.kanji or parsed_kanji

    counts: collections.Counter = collections.Counter()
    if not args.no_glossary:
        md_body, counts = apply_glossary(md_body, load_glossary())

    manifest = load_manifest()
    chapters = manifest["chapters"]
    if any(c["id"] == args.id for c in chapters):
        raise SystemExit(f"Chapter '{args.id}' already exists in {MANIFEST_PATH}")

    known_phases = {p["id"] for p in manifest.get("phases", [])}
    if args.phase not in known_phases:
        print(
            f"Warning: phase '{args.phase}' is not defined in {MANIFEST_PATH} phases ({sorted(known_phases)}).",
            file=sys.stderr,
        )

    is_prologue = is_prologue_chapter(args.number, args.id)
    if is_prologue:
        insert_idx = find_prologue_insert_index(manifest, args.phase, args.volume)
        badge, end_label = "P", "Конец пролога"
    else:
        insert_idx = len(chapters)
        if args.number == "Интерлюдия":
            badge, end_label = "I", "Конец интерлюдии"
        else:
            badge = args.number.replace("Глава ", "")
            end_label = "Конец главы"

    new_order = insert_idx + 1
    shifted_count = len(chapters) - insert_idx
    before_id = chapters[insert_idx]["id"] if insert_idx < len(chapters) else None

    if args.dry_run:
        pos_desc = (
            f"order={new_order} (before '{before_id}', shifting {shifted_count} chapter(s) forward)"
            if before_id
            else f"order={new_order} (appended at end)"
        )
        print(f"[DRY RUN] source={args.source_file.name}, id={args.id}, title={header_title!r}, kanji={kanji!r}")
        print(f"Manifest position: {pos_desc}")
        print(f"Auto-highlighted terms ({sum(counts.values())} total): {dict(counts)}")
        shown = 0
        for ln in md_body.splitlines():
            if "{" in ln:
                print("  Sample:", ln[:140])
                shown += 1
                if shown >= 5:
                    break
        return

    CHAPTERS_DIR.mkdir(parents=True, exist_ok=True)
    out_js = CHAPTERS_DIR / f"{args.id}.js"
    out_js.write_text(
        f"window.REZERO_REGISTER_CHAPTER({json.dumps(args.id)}, `\n"
        f"{escape_template_literal(md_body)}\n"
        f"`);\n",
        encoding="utf-8",
    )

    subtitle = header_title if header_title.startswith("«") else f"«{header_title}»"
    entry = {
        "id": args.id,
        "order": new_order,
        "phaseId": args.phase,
        "volume": args.volume,
        "number": args.number,
        "badge": badge,
        "title": f"Re:Zero — Арка 10, {args.number}",
        "headerTitle": header_title,
        "cardTitle": header_title.strip("«»"),
        "subtitle": subtitle,
        "kanji": kanji,
        "endLabel": end_label,
    }

    chapters.insert(insert_idx, entry)
    for idx, ch in enumerate(chapters, start=1):
        ch["order"] = idx

    save_manifest(manifest)
    summary = ", ".join(f"{{{k}}} ×{v}" for k, v in counts.most_common()) if counts else "нет совпадений"
    if shifted_count > 0:
        print(
            f"Imported {out_js} and inserted '{args.id}' as first chapter of {args.phase} "
            f"(order={new_order}, before '{before_id}', shifted {shifted_count} chapter(s) forward) in {MANIFEST_PATH}"
        )
    else:
        print(f"Imported {out_js} and registered '{args.id}' (order={new_order}) in {MANIFEST_PATH}")
    print(f"Auto-highlighted terms: {summary}")


if __name__ == "__main__":
    main()
