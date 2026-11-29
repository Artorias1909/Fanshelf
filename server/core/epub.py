"""EPUB 3 export (with toc.ncx for older readers)."""
import io
import re
import uuid
import zipfile
from datetime import datetime, timezone
from html import escape

SITE_NAMES = {"ao3": "Archive of Our Own", "ffnet": "FanFiction.net"}

CSS = """body{font-family:serif;line-height:1.5;margin:0 4%}
h1,h2{text-align:center;line-height:1.25}
.meta{font-size:.9em}.meta dt{font-weight:bold;margin-top:.4em}.meta dd{margin-left:1em}
.fs-notes{border-left:3px solid #999;padding-left:.8em;margin:1em 0;font-size:.92em;color:#444}
.fs-notes-title{font-weight:bold;margin:0 0 .3em}
hr{border:none;border-top:1px solid #999;margin:1.5em 20%}
blockquote{margin:1em 1.5em}
"""


def _x(s):
    """Escape text for XML/XHTML (``None`` → empty)."""
    return escape(str(s or ""), quote=True)


def _page(title, body, lang):
    """Complete XHTML page for the EPUB (with stylesheet)."""
    return f"""<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="{lang}" lang="{lang}">
<head><meta charset="utf-8"/><title>{_x(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>
{body}
</body>
</html>"""


def _lang_code(language):
    """Language name from AO3/FF.net ("English", "Deutsch" …) → BCP-47 code for the EPUB metadata."""
    m = {"english": "en", "deutsch": "de", "german": "de", "español": "es", "spanish": "es",
         "français": "fr", "french": "fr", "italiano": "it", "русский": "ru", "português": "pt",
         "polski": "pl", "nederlands": "nl", "中文": "zh", "日本語": "ja"}
    return m.get((language or "").strip().lower(), "en")


def safe_filename(story):
    """File name "Author - Title.epub" without characters file systems dislike (max. 150 characters)."""
    base = f"{story.get('author') or 'Unbekannt'} - {story.get('title') or 'Story'}"
    base = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", base).strip(" .")
    return (base[:150] or "story") + ".epub"


LABELS = {
    "de": {"source": "Quelle", "author": "Autor", "fandom": "Fandom", "rating": "Rating",
           "language": "Sprache", "status": "Status", "complete": "Abgeschlossen",
           "in_progress": "In Arbeit", "words": "Wörter", "chapters": "Kapitel",
           "published": "Veröffentlicht", "updated": "Aktualisiert", "by": "von",
           "summary": "Zusammenfassung", "title_page": "Titelseite", "toc": "Inhalt",
           "warnings": "Warnungen", "categories": "Kategorien", "relationships": "Beziehungen",
           "characters": "Figuren", "freeform": "Tags", "genres": "Genre", "series": "Serie"},
    "en": {"source": "Source", "author": "Author", "fandom": "Fandom", "rating": "Rating",
           "language": "Language", "status": "Status", "complete": "Complete",
           "in_progress": "In progress", "words": "Words", "chapters": "Chapters",
           "published": "Published", "updated": "Updated", "by": "by",
           "summary": "Summary", "title_page": "Title page", "toc": "Contents",
           "warnings": "Warnings", "categories": "Categories", "relationships": "Relationships",
           "characters": "Characters", "freeform": "Tags", "genres": "Genre", "series": "Series"},
}


def build_epub(story, chapters, ui_lang="de"):
    """Story + chapters → EPUB 3 file (bytes) with title page, table of contents (nav + NCX) and chapters.

    ``ui_lang`` decides the labels (de/en); the book language comes from ``story['language']``.
    """
    L = LABELS.get(ui_lang, LABELS["de"])
    lang = _lang_code(story.get("language"))
    book_id = f"urn:uuid:{uuid.uuid5(uuid.NAMESPACE_URL, story.get('url') or str(story['id']))}"
    # fixed timestamps from the save date: the same version yields byte-identical files and therefore
    # the same document hash for the KOReader sync (see kosync.py)
    stamp = datetime.fromtimestamp(float(story.get("fetched_at") or 0), timezone.utc)
    modified = stamp.strftime("%Y-%m-%dT%H:%M:%SZ")
    zdate = max(stamp.timetuple()[:6], (1980, 1, 1, 0, 0, 0))

    # title page with metadata
    sep = "." if ui_lang == "de" else ","
    rows = [(L["source"], f'<a href="{_x(story.get("url"))}">{_x(SITE_NAMES.get(story["site"], story["site"]))}</a>'),
            (L["author"], _x(story.get("author"))),
            (L["fandom"], _x(", ".join(story.get("fandoms") or []))),
            (L["rating"], _x(story.get("rating"))),
            (L["language"], _x(story.get("language"))),
            (L["status"], L["complete"] if story.get("status") == "complete" else L["in_progress"]),
            (L["words"], f"{int(story.get('words') or 0):,}".replace(",", sep)),
            (L["chapters"], f"{len(chapters)}/{story.get('chapters_total') or '?'}"),
            (L["published"], _x(story.get("published"))),
            (L["updated"], _x(story.get("updated")))]
    for cat, vals in (story.get("tags") or {}).items():
        if vals and cat != "fandom_tags":
            rows.append((_x(L.get(cat, cat)), _x(", ".join(vals))))
    meta = "".join(f"<dt>{k}</dt><dd>{v}</dd>" for k, v in rows if v)
    title_body = (f"<h1>{_x(story['title'])}</h1><p style=\"text-align:center\">{L['by']} {_x(story.get('author'))}</p>"
                  f"<dl class=\"meta\">{meta}</dl>")
    if story.get("summary"):
        title_body += f"<h2>{L['summary']}</h2><div>{story['summary']}</div>"

    files = [("title.xhtml", L["title_page"], _page(story["title"], title_body, lang))]
    for ch in chapters:
        name = f"ch{ch['idx'] + 1:04d}.xhtml"
        body = f"<h2>{_x(ch['title'])}</h2>\n{ch['html']}"
        files.append((name, ch["title"], _page(ch["title"], body, lang)))

    manifest = "\n".join(
        f'<item id="f{i}" href="{n}" media-type="application/xhtml+xml"/>' for i, (n, _, _) in enumerate(files))
    spine = "\n".join(f'<itemref idref="f{i}"/>' for i in range(len(files)))
    subjects = "".join(f"<dc:subject>{_x(f)}</dc:subject>" for f in story.get("fandoms") or [])
    opf = f"""<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="{lang}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="bookid">{book_id}</dc:identifier>
<dc:title>{_x(story['title'])}</dc:title>
<dc:creator>{_x(story.get('author'))}</dc:creator>
<dc:language>{lang}</dc:language>
<dc:publisher>{_x(SITE_NAMES.get(story['site'], ''))}</dc:publisher>
<dc:source>{_x(story.get('url'))}</dc:source>
{subjects}
<meta property="dcterms:modified">{modified}</meta>
</metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
<item id="css" href="style.css" media-type="text/css"/>
{manifest}
</manifest>
<spine toc="ncx">
{spine}
</spine>
</package>"""

    nav_items = "\n".join(f'<li><a href="{n}">{_x(t)}</a></li>' for n, t, _ in files)
    nav = _page(L["toc"], f'<nav epub:type="toc" id="toc"><h1>{L["toc"]}</h1><ol>{nav_items}</ol></nav>', lang)
    points = "\n".join(
        f'<navPoint id="p{i}" playOrder="{i + 1}"><navLabel><text>{_x(t)}</text></navLabel>'
        f'<content src="{n}"/></navPoint>' for i, (n, t, _) in enumerate(files))
    ncx = f"""<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
<head><meta name="dtb:uid" content="{book_id}"/></head>
<docTitle><text>{_x(story['title'])}</text></docTitle>
<navMap>{points}</navMap>
</ncx>"""

    buf = io.BytesIO()
    def info(name):
        zi = zipfile.ZipInfo(name, date_time=zdate)
        zi.external_attr = 0o644 << 16
        return zi

    with zipfile.ZipFile(buf, "w") as z:
        z.writestr(info("mimetype"), "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        z.writestr(info("META-INF/container.xml"),
                   '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
                   '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>'
                   '</rootfiles></container>', compress_type=zipfile.ZIP_DEFLATED)
        z.writestr(info("OEBPS/content.opf"), opf, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr(info("OEBPS/nav.xhtml"), nav, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr(info("OEBPS/toc.ncx"), ncx, compress_type=zipfile.ZIP_DEFLATED)
        z.writestr(info("OEBPS/style.css"), CSS, compress_type=zipfile.ZIP_DEFLATED)
        for n, _, content in files:
            z.writestr(info(f"OEBPS/{n}"), content, compress_type=zipfile.ZIP_DEFLATED)
    return buf.getvalue()
