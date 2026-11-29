"""Normalize fandom names.

AO3 appends extras to fandom tags, FanFiction.net does not:
    "Harry Potter - J. K. Rowling"                                  → "Harry Potter"
    "Percy Jackson and the Olympians & Related Fandoms - All Media Types" → "Percy Jackson and the Olympians"
    "Sherlock (TV)"                                                 → "Sherlock"
    "僕のヒーローアカデミア | Boku no Hero Academia | My Hero Academia"    → "My Hero Academia"
The main name is stored; the original tag is kept in tags["fandom_tags"].
"""
import re

_PAREN = re.compile(r"\s*\([^()]*\)\s*$")                 # "(TV)", "(Movies)", "(Anime & Manga)"
_RELATED = re.compile(r"\s*&\s*Related Fandoms\s*$", re.I)
_CREATOR = re.compile(r"\s+[-–—]\s+.*$")                    # " - J. K. Rowling", " - All Media Types"
_SPACE = re.compile(r"\s+")


def canonical(name):
    """Main name of a fandom (see module docstring); never empty unless the input is."""
    original = _SPACE.sub(" ", str(name or "")).strip()
    if not original:
        return ""
    n = original
    if " | " in n:                     # multilingual: the last name is usually the English one
        n = n.split(" | ")[-1].strip()
    n = _RELATED.sub("", _CREATOR.sub("", n))
    prev = None
    while prev != n:                   # several parentheses at the end ("X (TV) (2005)")
        prev, n = n, _PAREN.sub("", n)
    n = _RELATED.sub("", n).strip()
    return n or original


def canonical_list(names):
    """Normalize and drop duplicates (case-insensitive), keeping the order."""
    out, seen = [], set()
    for f in names or []:
        c = canonical(f)
        if c and c.lower() not in seen:
            seen.add(c.lower())
            out.append(c)
    return out
