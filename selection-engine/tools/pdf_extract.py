import sys

path = sys.argv[1]
mode = sys.argv[2] if len(sys.argv) > 2 else "text"

try:
    import pymupdf
except Exception:
    pymupdf = None

try:
    from pypdf import PdfReader
except Exception:
    PdfReader = None


def rows_text(doc):
    out = []
    for page in doc:
        words = page.get_text("words")
        rows = {}
        for w in words:
            key = round((w[1] + w[3]) / 2 / 3)
            rows.setdefault(key, []).append(w)
        for k in sorted(rows):
            row = sorted(rows[k], key=lambda w: w[0])
            line = " ".join(w[4] for w in row).strip()
            if line:
                out.append(line)
    return "\n".join(out)


if pymupdf is not None:
    doc = pymupdf.open(path)
    text = rows_text(doc) if mode == "rows" else "\n".join(page.get_text("text") for page in doc)
elif PdfReader is not None:
    reader = PdfReader(path)
    text = "\n".join((page.extract_text() or "") for page in reader.pages)
else:
    sys.stderr.write("no PDF reader\n")
    sys.exit(3)

if not text.strip():
    sys.stderr.write("empty text layer\n")
    sys.exit(4)
sys.stdout.write(text)
