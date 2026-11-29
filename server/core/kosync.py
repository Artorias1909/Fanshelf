"""Helpers for KOReader's reading-progress sync ("kosync").

KOReader (and apps like Readest, Koodo Reader, Everbound) report the reading position of a book to a
sync server. The book is identified by a hash; the position comes as an *XPointer* (KOReader),
sometimes as an EPUB-CFI, and always additionally as a percentage.

This module converts between those and Fanshelf's position (chapter, 0-based, + share 0..1 within the
chapter). It knows the structure of the EPUBs from ``epub.py``: spine = title page, then the chapters
in order; every chapter file has an ``<h2>`` with the title as its ``<body>``'s first child, followed by
the chapter text. In KOReader spine item *n* (1-based) is ``/body/DocFragment[n]``, so chapter ``i``
is ``DocFragment[i + 2]``.
"""
import hashlib
import re
from html.parser import HTMLParser

#: spine items before the first chapter (title page)
FRONT_ITEMS = 1

VOID = {"br", "hr", "img", "wbr", "col", "area", "input", "meta", "link", "source", "embed", "param", "track"}
BLOCK = {"p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "li", "ul", "ol", "table", "tbody",
         "thead", "tfoot", "tr", "td", "th", "hr", "pre", "section", "article", "aside", "center", "dl", "dt",
         "dd", "figure", "figcaption", "header", "footer", "details", "summary", "address"}


def partial_md5(data):
    """Document hash as KOReader computes it (``util.partialMD5``, method "Binary").

    It hashes 1024 bytes each at offsets 0, 1024, 4096, 16384 … (1024 << 2i, i = 0..10). The first
    sample is written ``lshift(1024, -2)`` in KOReader's code – LuaJIT evaluates that (shift mod 32) to 0."""
    m = hashlib.md5()
    for i in range(-1, 11):
        off = 0 if i < 0 else 1024 << (2 * i)
        if off >= len(data):
            break
        m.update(data[off:off + 1024])
    return m.hexdigest()


def filename_md5(name):
    """Document hash of KOReader's "Filename" method (MD5 of the file name without folder)."""
    return hashlib.md5(name.encode("utf-8")).hexdigest()


# ---------------------------------------------------------------- Aufbau eines Kapitels
class _Node:
    __slots__ = ("tag", "children", "parent", "start", "end")

    def __init__(self, tag, parent, start):
        self.tag, self.parent, self.children, self.start, self.end = tag, parent, [], start, start


class _Tree(HTMLParser):
    """Builds a lean element tree and counts text characters (whitespace collapsed)."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = _Node("body", None, 0)
        self.cur = self.root
        self.pos = 0

    def handle_starttag(self, tag, attrs):
        node = _Node(tag, self.cur, self.pos)
        self.cur.children.append(node)
        if tag not in VOID:
            self.cur = node

    def handle_startendtag(self, tag, attrs):
        self.cur.children.append(_Node(tag, self.cur, self.pos))

    def handle_endtag(self, tag):
        n = self.cur
        while n is not self.root and n.tag != tag:   # close unclosed elements along the way
            n = n.parent
        if n is self.root:
            return
        c = self.cur
        while c is not n.parent:
            c.end = self.pos
            c = c.parent
        self.cur = n.parent

    def handle_data(self, data):
        self.pos += len(" ".join(data.split()))

    def close(self):
        super().close()
        c = self.cur
        while c is not None:
            c.end = self.pos
            c = c.parent
        self.root.end = self.pos
        return self.root


def chapter_tree(title, html):
    """Element tree of a chapter's ``<body>`` as it is in the EPUB (``<h2>`` + chapter text)."""
    from html import escape
    p = _Tree()
    p.feed(f"<h2>{escape(title or '')}</h2>\n{html or ''}")
    return p.close()


def _segment(node):
    """XPointer step like crengine: ``tag``, or ``tag[n]`` when there are several siblings with that tag."""
    same = [c for c in node.parent.children if c.tag == node.tag]
    return node.tag if len(same) == 1 else f"{node.tag}[{same.index(node) + 1}]"


def _path(node):
    parts = []
    while node.parent is not None:
        parts.append(_segment(node))
        node = node.parent
    return "/".join(reversed(parts))


def _leaf_blocks(root):
    """Blocks without block children (paragraphs, headings …) in reading order."""
    out = []

    def has_block(n):
        return n.tag in BLOCK or any(has_block(c) for c in n.children)

    def walk(n):
        for c in n.children:
            if c.tag in BLOCK and not any(has_block(k) for k in c.children):
                out.append(c)
            elif has_block(c):
                walk(c)

    walk(root)
    return out


# ---------------------------------------------------------------- Fanshelf → KOReader
def to_xpointer(chapter, pos, title, html):
    """Fanshelf position → XPointer to the paragraph where ``pos`` (0..1) falls in the chapter."""
    base = f"/body/DocFragment[{chapter + FRONT_ITEMS + 1}]/body"
    root = chapter_tree(title, html)
    blocks = _leaf_blocks(root)
    if not blocks:
        return base
    target = max(0.0, min(1.0, pos)) * root.end
    pick = blocks[0]
    for b in blocks:
        if b.start <= target:
            pick = b
        else:
            break
    return f"{base}/{_path(pick)}"


def to_percentage(chapter, pos, words):
    """Fanshelf position → share of the whole book (0..1), weighted by words per chapter."""
    total = sum(words) or 1
    chapter = max(0, min(chapter, len(words) - 1)) if words else 0
    done = sum(words[:chapter]) + (words[chapter] if words else 0) * max(0.0, min(1.0, pos))
    return round(min(1.0, done / total), 6)


# ---------------------------------------------------------------- KOReader → Fanshelf
_DOC = re.compile(r"/body/DocFragment\[(\d+)\](.*)")
_CFI = re.compile(r"epubcfi\(/6/(\d+)")


def chapter_of(progress, n_chapters):
    """Chapter (0-based) from an XPointer or EPUB-CFI; ``None`` if not recognizable.

    The title page counts as the start of chapter 0."""
    progress = progress or ""
    m = _DOC.match(progress)
    if m:
        item = int(m.group(1))
    else:
        m = _CFI.match(progress)
        if not m:
            return None
        item = int(m.group(1)) // 2          # CFI counts spine items in steps of two
    ch = item - FRONT_ITEMS - 1
    if ch < 0:
        return 0
    return min(ch, max(0, n_chapters - 1))


def pos_in_chapter(progress, title, html):
    """Share (0..1) within the chapter from the rest of an XPointer (``…/body/div/p[23]/text().15``).

    ``None`` if the path doesn't fit (then the caller uses the percentage)."""
    m = _DOC.match(progress or "")
    if not m:
        return None
    rest = m.group(2)
    if not rest.startswith("/body"):
        return 0.0 if not rest else None
    root = chapter_tree(title, html)
    if root.end <= 0:
        return 0.0
    node, offset = root, 0
    for seg in rest[len("/body"):].split("/"):
        if not seg:
            continue
        t = re.match(r"text\(\)(?:\[\d+\])?(?:\.(\d+))?$", seg)
        if t:
            offset = int(t.group(1) or 0)
            break
        s = re.match(r"([A-Za-z][\w-]*)(?:\[(\d+)\])?(?:\.\d+)?$", seg)
        if not s:
            return None
        same = [c for c in node.children if c.tag == s.group(1).lower()]
        idx = int(s.group(2) or 1) - 1
        if not 0 <= idx < len(same):
            return None
        node = same[idx]
    at = node.start + min(offset, max(0, node.end - node.start))
    return round(min(1.0, at / root.end), 6)


def from_percentage(percentage, words):
    """Share of the whole book → (chapter, share within the chapter), weighted by words."""
    if not words:
        return 0, 0.0
    target = max(0.0, min(1.0, float(percentage or 0))) * (sum(words) or 1)
    acc = 0
    for i, w in enumerate(words):
        if target < acc + w or i == len(words) - 1:
            return i, round(min(1.0, max(0.0, (target - acc) / w)) if w else 0.0, 6)
        acc += w
    return len(words) - 1, 1.0
