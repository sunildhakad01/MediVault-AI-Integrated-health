# AI-Vaidya — ingestion_service/app.py | MediVault Platform
# ===========================================================
# Document AI ingestion microservice (Roadmap A1). Layout-aware PDF parsing that
# preserves headings, reading order, and — critically for medical guidelines —
# extracts TABLES as structured rows rendered into text templates (lab reference
# ranges, dosage tables, immunisation schedules), which naive pdftotext destroys.
# OCR fallback (pytesseract) for scanned government PDFs, used only when a page
# yields no extractable text and the OCR stack is available.
#
#   pip install -r requirements.txt
#   uvicorn app:app --host 127.0.0.1 --port 8002 --ws none
#
# POST /parse { "url": "...", "pdf_base64": "..." } ->
#   { "blocks": [{ "type": "heading|paragraph|table", "text": ..., "page": n }],
#     "text": "<assembled markdown>", "sha256": "...", "pages": n, "ocr_used": bool }
#
# The assembled markdown feeds the existing Node ingest pipeline unchanged
# (chunk -> contextual prefix -> concepts -> embed), so tables arrive as clean
# "Header: value | value" lines that chunk well and answer numeric lookups.

import base64
import hashlib
import io
import os
import re
from typing import List, Optional

import pdfplumber
import requests
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

app = FastAPI(title="AI-Vaidya Ingestion Service")

# OCR is optional — only wired if the stack is importable.
try:
    import pytesseract  # noqa
    from PIL import Image  # noqa
    _OCR = True
except Exception:
    _OCR = False


class ParseRequest(BaseModel):
    url: Optional[str] = None
    pdf_base64: Optional[str] = None
    ocr: bool = True


def _load_pdf_bytes(req: ParseRequest) -> bytes:
    if req.pdf_base64:
        return base64.b64decode(req.pdf_base64)
    if req.url:
        r = requests.get(req.url, timeout=30, headers={"User-Agent": "AI-Vaidya/1.0"})
        r.raise_for_status()
        return r.content
    raise HTTPException(status_code=400, detail="Provide url or pdf_base64")


def _looks_like_heading(line: str) -> bool:
    s = line.strip()
    if not s or len(s) > 90:
        return False
    # ALL-CAPS, or Title Case short line, or a numbered section header.
    if re.match(r"^\d+(\.\d+)*\s+[A-Z]", s):
        return True
    if s.isupper() and len(s.split()) <= 12:
        return True
    return False


def _table_to_text(table: List[List[Optional[str]]]) -> str:
    """Render a table as structured 'header: c1 | c2' lines (A1 numeric-lookup win)."""
    rows = [[(c or "").strip().replace("\n", " ") for c in row] for row in table if any(row)]
    if not rows:
        return ""
    header = rows[0]
    out = []
    for row in rows[1:]:
        label = row[0] if row else ""
        rest = [f"{header[i]}: {row[i]}" for i in range(1, len(row)) if i < len(header) and row[i]]
        line = f"- {label}" + (f" ({'; '.join(rest)})" if rest else "")
        out.append(line)
    return "\n".join(out)


@app.get("/health")
def health():
    return {"status": "ok", "ocr_available": _OCR, "parser": "pdfplumber"}


@app.post("/parse")
def parse(req: ParseRequest):
    data = _load_pdf_bytes(req)
    sha256 = hashlib.sha256(data).hexdigest()
    blocks = []
    ocr_used = False

    with pdfplumber.open(io.BytesIO(data)) as pdf:
        for pageno, page in enumerate(pdf.pages, start=1):
            # 1) Tables first (structured), so they aren't flattened into prose.
            for table in (page.extract_tables() or []):
                t = _table_to_text(table)
                if t:
                    blocks.append({"type": "table", "text": t, "page": pageno})

            # 2) Text (layout-preserving), split into heading/paragraph blocks.
            text = page.extract_text(x_tolerance=1.5, y_tolerance=2) or ""
            if not text.strip() and req.ocr and _OCR:
                try:
                    img = page.to_image(resolution=200).original
                    text = pytesseract.image_to_string(img)
                    ocr_used = True
                except Exception:
                    text = ""

            para = []
            for line in text.split("\n"):
                if _looks_like_heading(line):
                    if para:
                        blocks.append({"type": "paragraph", "text": " ".join(para), "page": pageno})
                        para = []
                    blocks.append({"type": "heading", "text": line.strip(), "page": pageno})
                elif line.strip():
                    para.append(line.strip())
            if para:
                blocks.append({"type": "paragraph", "text": " ".join(para), "page": pageno})

        pages = len(pdf.pages)

    # Assemble markdown: headings as ##, tables/paragraphs as blocks.
    md = []
    for b in blocks:
        if b["type"] == "heading":
            md.append(f"## {b['text']}")
        elif b["type"] == "table":
            md.append(b["text"])
        else:
            md.append(b["text"])
    return {
        "blocks": blocks,
        "text": "\n\n".join(md),
        "sha256": sha256,
        "pages": pages,
        "ocr_used": ocr_used,
    }
