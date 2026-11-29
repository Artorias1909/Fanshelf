"""Allow-list HTML sanitizer.

Takes the HTML the browser extracted from AO3/FF.net and returns well-formed XHTML
(usable in the reader and directly in the EPUB). Everything not on the allow-list is
removed; scripts, styles, iframes etc. including their content.
"""
from html import escape, unescape
from html.parser import HTMLParser
import re

ALLOWED_TAGS = {
    "p", "br", "hr", "em", "i", "strong", "b", "u", "s", "strike", "del", "ins",
    "sub", "sup", "span", "div", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6",
    "ul", "ol", "li", "dl", "dt", "dd", "table", "thead", "tbody", "tfoot", "tr",
    "td", "th", "caption", "a", "img", "center", "small", "big", "pre", "code",
    "abbr", "cite", "q", "details", "summary", "figure", "figcaption", "mark",
}
VOID_TAGS = {"br", "hr", "img"}
# the content of these tags is dropped completely
DROP_CONTENT = {"script", "style", "iframe", "object", "embed", "noscript",
                "template", "form", "button", "select", "textarea", "svg", "math",
                "head", "title", "audio", "video"}
BLOCK_TAGS = {"p", "div", "blockquote", "ul", "ol", "dl", "table", "pre", "hr",
              "h1", "h2", "h3", "h4", "h5", "h6", "center", "details", "figure"}

ALLOWED_ATTRS = {
    "*": {"title", "dir", "lang", "style", "align", "class"},
    "a": {"href"},
    "img": {"src", "alt", "width", "height"},
    "td": {"colspan", "rowspan"},
    "th": {"colspan", "rowspan"},
    "ol": {"start", "type"},
    "abbr": set(),
}
BAD_STYLE = re.compile(r"url\s*\(|expression|@import|javascript:|behavior|position\s*:\s*(fixed|absolute)", re.I)
SAFE_URL = re.compile(r"^(https?:|mailto:|#)", re.I)
_TAG = re.compile(r"<[^>]+>")
_SPACE = re.compile(r"\s+")


class _Sanitizer(HTMLParser):
    """Streaming parser: lets only allowed tags/attributes through and closes open tags cleanly.

    ``stack`` = open allowed tags, ``drop_depth`` > 0 = we are inside a dropped element.
    """
    def __init__(self):
        """Create an empty output buffer."""
        super().__init__(convert_charrefs=True)
        self.out = []
        self.stack = []
        self.drop_depth = 0

    def _attrs(self, tag, attrs):
        """Allowed attributes of a tag as a finished string (dangerous URLs/styles are dropped)."""
        allowed = ALLOWED_ATTRS["*"] | ALLOWED_ATTRS.get(tag, set())
        parts = []
        for name, value in attrs:
            name = name.lower()
            if name not in allowed or value is None:
                continue
            value = value.strip()
            if name in ("href", "src") and not SAFE_URL.match(value):
                continue
            if name == "style" and BAD_STYLE.search(value):
                continue
            if name in ("width", "height", "colspan", "rowspan", "start") and not value.isdigit():
                continue
            if name == "class":
                value = " ".join(c for c in value.split() if c.startswith("fs-"))
                if not value:
                    continue
            parts.append(f' {name}="{escape(value, quote=True)}"')
        if tag == "a" and any(p.startswith(" href=") for p in parts):
            parts.append(' rel="noopener noreferrer"')
        return "".join(parts)

    def handle_starttag(self, tag, attrs):
        """Take over or drop an opening tag; closes an open ``<p>`` before block elements."""
        tag = tag.lower()
        if tag in DROP_CONTENT:
            if tag not in VOID_TAGS:
                self.drop_depth += 1
            return
        if self.drop_depth or tag not in ALLOWED_TAGS:
            return
        # implicit </p> when a block starts inside a <p>
        if tag in BLOCK_TAGS or tag == "p":
            if self.stack and self.stack[-1] == "p":
                self.out.append("</p>")
                self.stack.pop()
        a = self._attrs(tag, attrs)
        if tag in VOID_TAGS:
            self.out.append(f"<{tag}{a}/>")
        else:
            self.out.append(f"<{tag}{a}>")
            self.stack.append(tag)

    def handle_startendtag(self, tag, attrs):
        """Self-closing tag (``<br/>``, ``<p/>``) – treated as start + end."""
        self.handle_starttag(tag, attrs)
        if tag.lower() not in VOID_TAGS:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        """Closing tag; also closes all tags still open inside it (repairs badly nested HTML)."""
        tag = tag.lower()
        if tag in DROP_CONTENT:
            if self.drop_depth:
                self.drop_depth -= 1
            return
        if self.drop_depth or tag in VOID_TAGS or tag not in self.stack:
            return
        while self.stack:
            t = self.stack.pop()
            self.out.append(f"</{t}>")
            if t == tag:
                break

    def handle_data(self, data):
        """Take over text (escaped), except inside dropped elements."""
        if not self.drop_depth:
            self.out.append(escape(data, quote=False))

    def result(self):
        """Output with all still-open tags closed."""
        while self.stack:
            self.out.append(f"</{self.stack.pop()}>")
        return "".join(self.out)


def sanitize_html(html: str) -> str:
    """Any HTML → safe, well-formed XHTML fragment (empty input → "")."""
    if not html:
        return ""
    s = _Sanitizer()
    s.feed(html)
    s.close()
    return s.result().strip()


def html_to_text(html: str) -> str:
    """Rough plain text, e.g. for word counts and search."""
    text = _TAG.sub(" ", html or "")
    return _SPACE.sub(" ", unescape(text)).strip()


def count_words(html: str) -> int:
    """Words in the visible text of an HTML fragment."""
    t = html_to_text(html)
    return len(t.split()) if t else 0
