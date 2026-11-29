"""Recognize the same story on AO3 and FanFiction.net (crossposts).

Result of ``classify``:
    "strong"  title (almost) equal AND same author            → link automatically
    "weak"    title equal, different author, fandom matches   → ask the user ("Same story?")
    None      no match

"Almost equal" means: after normalization (lowercase, no punctuation/accents, no leading
"The/Der/…", "&" = "and") at least 90 % similar (``difflib.SequenceMatcher``).
"""
import re
import unicodedata
from difflib import SequenceMatcher

from .fandoms import canonical

STOP = {"the", "a", "an", "der", "die", "das", "ein", "eine"}   # leading articles (English and German titles)
MIN_RATIO = 0.9
_NON_ALNUM = re.compile(r"[^a-z0-9]+")
_AUTHOR_SPLIT = re.compile(r",|&| and ")


def norm(s):
    """Lowercase ASCII, only letters/digits separated by spaces; "&" → "and"."""
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    return _NON_ALNUM.sub(" ", s.replace("&", " and ")).strip()


def title_key(s):
    """Normalized title without a leading article."""
    words = norm(s).split()
    if len(words) > 1 and words[0] in STOP:
        words = words[1:]
    return " ".join(words)


def author_keys(s):
    """Set of normalized author names. AO3 can have several ("a, b"); spaces don't count."""
    keys = (norm(p).replace(" ", "") for p in _AUTHOR_SPLIT.split(s or ""))
    return {k for k in keys if k}


def fandom_tokens(fandoms):
    """Normalized main names: "Harry Potter - J. K. Rowling" and "Harry Potter" → {"harry potter"}."""
    return {k for k in (norm(canonical(f)) for f in fandoms or []) if k}


def authors_match(a, b):
    """Same author? Also if one name starts the other (5+ characters), e.g. "Rachel500"/"Rachel500x"."""
    ka, kb = author_keys(a), author_keys(b)
    return any(x == y or (min(len(x), len(y)) >= 5 and (x.startswith(y) or y.startswith(x)))
               for x in ka for y in kb)


def fandoms_overlap(fa, fb):
    """Do the stories share a fandom? If one side has none: assume yes."""
    ta, tb = fandom_tokens(fa), fandom_tokens(fb)
    if not ta or not tb:
        return True
    return any(x == y or x in y or y in x for x in ta for y in tb)


def _similar(ta, tb):
    """Are two normalized titles similar enough (SequenceMatcher ratio ≥ MIN_RATIO)?

    The cheap upper bounds (length, real_quick_ratio, quick_ratio) rule out most pairs before the
    expensive ``ratio()`` runs – important because ``lookup`` compares against the whole library.
    """
    if ta == tb:
        return True
    # quick test: with very different lengths the ratio can never reach MIN_RATIO
    la, lb = len(ta), len(tb)
    if 2 * min(la, lb) / (la + lb) < MIN_RATIO:
        return False
    m = SequenceMatcher(None, ta, tb)
    return m.real_quick_ratio() >= MIN_RATIO and m.quick_ratio() >= MIN_RATIO and m.ratio() >= MIN_RATIO


def classify(page, story):
    """Compare the current page (``title``, ``author``, ``fandoms``) with a stored story."""
    ta, tb = title_key(page.get("title")), title_key(story.get("title"))
    if not ta or not tb or not _similar(ta, tb):
        return None
    if authors_match(page.get("author"), story.get("author")):
        return "strong"
    if ta == tb and fandoms_overlap(page.get("fandoms"), story.get("fandoms")):
        return "weak"
    return None
