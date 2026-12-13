"""Bounded, text-only extraction for documents received in QQ chat.

This intentionally supports common text and Office Open XML formats without
executing embedded content. PDF extraction is optional when pypdf is installed.
"""
from __future__ import annotations

import html
import re
import zipfile
from html.parser import HTMLParser
from pathlib import Path
from xml.etree import ElementTree

MAX_FILE_BYTES = 20 * 1024 * 1024
MAX_ARCHIVE_BYTES = 64 * 1024 * 1024
MAX_ARCHIVE_ITEMS = 2048
MAX_TEXT_CHARS = 8000


class _TextHTML(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self._hidden = 0

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style", "noscript"}:
            self._hidden += 1

    def handle_endtag(self, tag):
        if tag in {"script", "style", "noscript"} and self._hidden:
            self._hidden -= 1

    def handle_data(self, data):
        if not self._hidden:
            value = " ".join(data.split())
            if value:
                self.parts.append(value)


def _clean(text: str) -> str:
    text = html.unescape(str(text or "")).replace("\x00", "")
    text = re.sub(r"[ \t\f\v]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()[:MAX_TEXT_CHARS]


def _xml_text(raw: bytes, tags: set[str]) -> str:
    root = ElementTree.fromstring(raw)
    return "\n".join(
        node.text or "" for node in root.iter()
        if node.tag.rsplit("}", 1)[-1] in tags and node.text
    )


def _zip_checked(path: Path):
    archive = zipfile.ZipFile(path)
    infos = archive.infolist()
    if len(infos) > MAX_ARCHIVE_ITEMS:
        archive.close()
        raise ValueError("压缩文档包含过多条目")
    if sum(max(0, x.file_size) for x in infos) > MAX_ARCHIVE_BYTES:
        archive.close()
        raise ValueError("文档解压后超过安全上限")
    return archive


def _docx(path: Path) -> str:
    with _zip_checked(path) as zf:
        raw = zf.read("word/document.xml")
    return _xml_text(raw, {"t"})


def _pptx(path: Path) -> str:
    with _zip_checked(path) as zf:
        names = sorted((n for n in zf.namelist()
                        if re.fullmatch(r"ppt/slides/slide\d+\.xml", n)),
                       key=lambda n: int(re.search(r"slide(\d+)", n).group(1)))
        return "\n".join(_xml_text(zf.read(n), {"t"}) for n in names)


def _xlsx(path: Path) -> str:
    with _zip_checked(path) as zf:
        shared = []
        if "xl/sharedStrings.xml" in zf.namelist():
            root = ElementTree.fromstring(zf.read("xl/sharedStrings.xml"))
            shared = ["".join(node.text or "" for node in item.iter()
                               if node.tag.rsplit("}", 1)[-1] == "t")
                      for item in root]
        sheets = sorted((n for n in zf.namelist()
                         if re.fullmatch(r"xl/worksheets/sheet\d+\.xml", n)),
                        key=lambda n: int(re.search(r"sheet(\d+)", n).group(1)))
        rows = []
        for name in sheets:
            root = ElementTree.fromstring(zf.read(name))
            for row in root.iter():
                if row.tag.rsplit("}", 1)[-1] != "row":
                    continue
                values = []
                for cell in row:
                    if cell.tag.rsplit("}", 1)[-1] != "c":
                        continue
                    typ = cell.attrib.get("t", "")
                    val = next((x.text or "" for x in cell
                                if x.tag.rsplit("}", 1)[-1] == "v"), "")
                    if typ == "s":
                        try:
                            val = shared[int(val)]
                        except (ValueError, IndexError):
                            val = ""
                    elif typ == "inlineStr":
                        val = "".join(x.text or "" for x in cell.iter()
                                      if x.tag.rsplit("}", 1)[-1] == "t")
                    if val:
                        values.append(val)
                if values:
                    rows.append("\t".join(values))
    return "\n".join(rows)


def extract(path, *, filename: str | None = None) -> dict:
    """Return {text, status}; never executes macros or follows external links."""
    file_path = Path(path)
    # Private attachment stores may use opaque filenames on disk; callers can
    # provide the already-sanitized display filename solely for format dispatch.
    suffix = Path(filename or file_path.name).suffix.lower()
    try:
        size = file_path.stat().st_size
        if size > MAX_FILE_BYTES:
            return {"text": "", "status": "too_large"}
        if suffix in {".txt", ".md", ".csv", ".tsv", ".json", ".jsonl",
                      ".yaml", ".yml", ".log", ".xml"}:
            raw = file_path.read_bytes()
            text = ""
            for encoding in ("utf-8-sig", "gb18030", "utf-16"):
                try:
                    text = raw.decode(encoding)
                    break
                except UnicodeError:
                    continue
            if not text:
                return {"text": "", "status": "decode_error"}
        elif suffix in {".html", ".htm"}:
            parser = _TextHTML()
            parser.feed(file_path.read_text(encoding="utf-8", errors="replace"))
            text = "\n".join(parser.parts)
        elif suffix == ".docx":
            text = _docx(file_path)
        elif suffix == ".pptx":
            text = _pptx(file_path)
        elif suffix == ".xlsx":
            text = _xlsx(file_path)
        elif suffix == ".pdf":
            try:
                from pypdf import PdfReader
            except ImportError:
                return {"text": "", "status": "unsupported_pdf"}
            reader = PdfReader(str(file_path), strict=False)
            text = "\n".join((page.extract_text() or "")
                             for page in reader.pages[:40])
        else:
            return {"text": "", "status": "unsupported"}
        cleaned = _clean(text)
        return {"text": cleaned, "status": "ok" if cleaned else "empty"}
    # Attachments are untrusted input; parser-specific failures (for example an
    # encrypted/corrupt PDF) must not bubble up and abort the enclosing chat.
    except Exception as exc:  # noqa: BLE001
        return {"text": "", "status": "error", "error": str(exc)[:160]}


def extract_many(items, *, max_files: int = 3) -> tuple[str, list[str]]:
    """Extract up to three documents and return bounded prompt text + notices."""
    blocks, notices = [], []
    for item in list(items or [])[:max_files]:
        try:
            path = item.get("path") if isinstance(item, dict) else item
            name = (str((item or {}).get("name") or (Path(path).name if path else "附件"))
                    if isinstance(item, dict) else Path(path).name)
            if not path:
                notices.append(name[:100] + ":invalid_path")
                continue
            result = extract(path)
        except Exception:  # noqa: BLE001
            name = str((item or {}).get("name") or "附件") if isinstance(item, dict) else "附件"
            notices.append(name[:100] + ":error")
            continue
        if result["status"] == "ok":
            blocks.append("【" + name[:100] + "】\n" + result["text"])
        else:
            notices.append(name[:100] + ":" + result["status"])
    return "\n\n".join(blocks)[:MAX_TEXT_CHARS], notices
