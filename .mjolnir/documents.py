#!/usr/bin/env python3
# mjolnir-generated: documents-checker
# edits here are overwritten; remove it with install.py remove
"""Hold a project's prose documents to the properties its configuration states.

The rule is `plugins/mjolnir/config/schema.md § 38`, which states it and carries
the measurement behind it. Neither is restated here.

⛔ Every value is **read from the configuration**: the governed set, the entry
points, the reference graph, the forbidden names, anything quoted and the link
targets exempted. Nothing of
any project is written in this file, and a project whose `documents.carrier` is
`none` has no subject here -- which is reported as *no subject* rather than as a
verdict, because a check that holds nothing reports green.

⛔ **The three kinds are the whole of what a check's green is worth**, and each
check below declares which it is:

  COMPUTED   the property is derived -- a cell counted, a link resolved, a
             document walked to -- so no reword reaches it;
  FORBIDDING a name must not appear, which is sound exactly where the forbidden
             thing is stable, and the entry states what makes it so;
  QUOTING    a sentence quoted back at the file it came from. ⛔ It is performed
             as the project configured it **and warned about on every run**: it
             goes red on an innocent reword and green when the claim is reworded
             into its opposite, so neither of its verdicts says what a reader
             takes it to say.

⚠️ It needs no stack, no credential and no network: it reads the index and the
files in it. ⚠️ Where a project states a budget, it also reads the history at
the merge base and runs the always-loaded commands the budget names; the
toolkit's own copy then derives the base branch through the claim carrier,
which may ask the remote which branch is its default. ⛔ And it runs no project's own domain checks -- whether a project's
request shapes each have a home in its layout is a property of that project's
subject matter, which § 38 leaves in that project's own script.

What is deliberately not held is stated once, with the rule, in
docs/single-source-of-truth.md#the-documents-against-the-graph-the-forbidden-list-and-their-own-blocks.

Usage:
    documents.py                  hold this project's documents
    documents.py --self-test      assert each check reddens on each planted
                                  violation and stays green on each planted
                                  exemption, then stop
"""

from __future__ import annotations

import argparse
import ast
import copy
import os
import posixpath
import re
import shlex
import subprocess
import sys
import unicodedata
from datetime import date
from typing import Callable, Iterable, Mapping, Optional, TypedDict, Union
from urllib.parse import unquote

# What a facet is made of, whether read through the configuration reader or
# rendered into this copy as a literal. ⛔ Stated here rather than imported from
# `config.py`, whose `Value` and `Block` these are, because this half imports
# nothing of the toolkit's (see `vendored_main`); the narrowing helpers below
# are that module's `as_block`, `as_list`, `as_text`, `as_texts` and
# `as_blocks` for the same reason.
Value = Union[None, bool, int, float, str, date, "list[Value]", "dict[str, Value]"]
Block = dict[str, Value]


def _block(value: Value) -> Block:
    return value if isinstance(value, dict) else {}


def _items(value: Value) -> list[Value]:
    return value if isinstance(value, list) else []


def _text(value: Value) -> str:
    return value if isinstance(value, str) else ""


def _texts(value: Value) -> list[str]:
    return [item for item in _items(value) if isinstance(item, str)]


def _blocks(value: Value) -> list[Block]:
    return [item for item in _items(value) if isinstance(item, dict)]


def _group(match: re.Match[str], group: int | str = 0) -> str:
    """The text a group of `match` caught, empty where it took no part."""
    caught: str | None = match.group(group)
    return caught or ""


def _findall(pattern: re.Pattern[str], text: str) -> list[str]:
    """Every match of a pattern with at most one group, as the text it caught."""
    caught: list[str] = pattern.findall(text)
    return caught


def _blank(found: re.Match[str]) -> str:
    """What a match shows, blanked character for character so lines keep their numbers."""
    return re.sub(r"[^\n]", " ", _group(found, 0))

# The facet this copy holds a tree to, and where that tree's documents are read
# from relative to the repository this copy sits in. ⛔ `None` in the toolkit's
# own copy and rendered by the install step, which is what lets a host run this
# file in a checkout holding neither the toolkit nor the configuration -- and
# what keeps one project's graph out of every other project's gate.
STATED: Block | None
STATED = {'root': '.',
 'facet': {'carrier': 'list',
           'files': ['README.md', 'CLAUDE.md'],
           'entry_points': ['README.md', 'CLAUDE.md'],
           'graph': [{'document': 'README.md',
                      'may_name': ['CLAUDE.md'],
                      'derived_from': []},
                     {'document': 'CLAUDE.md', 'may_name': [], 'derived_from': []}],
           'forbidden': [],
           'quoted': []}}

FACET = "documents"
LIST = "list"

COMPUTED, FORBIDDING, QUOTING = "computed", "forbidding", "quoting"

# An `@` import in a rules file, and a code span it is never read inside (§ 38): the harness
# resolves the path relative to the importing file and skips spans and fenced blocks.
IMPORT = re.compile(r"(?<![\w`@])@((?:\.{1,2}/)?[\w\-]+(?:[./][\w\-]+)*)")
CODE_SPAN = re.compile(r"`[^`\n]*`")

# A markdown inline link or image destination. The fragment is dropped: an
# anchor is a position inside the target and the edge is to the file.
LINK = re.compile(r"\]\(([^)\s]+)\)")
ABSOLUTE = re.compile(r"^[a-z][a-z0-9+.-]*:", re.I)
FENCE = re.compile(r"^[ \t]*(?P<delim>`{3,}|~{3,})(?P<info>[^\n]*)$")
# A delimiter row: pipes, dashes, colons and space, with at least one dash. The
# dash is required, so `|   |   |` is a row with nothing in it rather than the
# shape that makes the rows above it a table.
DELIMITER = re.compile(r"^[ \t]*\|[-|: \t]*$")

# --- what the link check reads ---------------------------------------------
#
# A link's destination, in each of the forms a renderer follows: inline, with or
# without angle brackets and a title, and a reference definition on a line of
# its own. ⛔ A footnote definition (`[^1]: …`) is prose and not a destination.
# ⚠️ A bare destination may carry balanced parentheses, which the host follows:
# `a_(b).png` cut at its first `)` is a working link reported missing.
INLINE_LINK = re.compile(
    r"\]\(\s*(?:<(?P<angled>[^>\n]*)>|(?P<bare>(?:[^()\s]|\([^()\s]*\))+))"
    r"(?:\s+[^)\n]*)?\)"
)
DEFINITION = re.compile(
    r"^ {0,3}\[(?!\^)[^\]\n]+\]:[ \t]*(?:<(?P<angled>[^>\n]*)>|(?P<bare>\S+))"
)
# What a renderer shows rather than follows: an HTML comment, and a code span
# held to one line -- an odd backtick otherwise pairs with one a paragraph away
# and hides every link between them.
SHOWN = re.compile(
    r"<!--.*?(?:-->|\Z)|(?P<ticks>`+)(?:(?!(?P=ticks))[^\n])*(?P=ticks)", re.S
)
# A fragment the host answers that names no heading: a line range.
A_LINE_RANGE = re.compile(r"^L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?$")
HEADING = re.compile(r"^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$")
# The underline of a setext heading, which makes the line above it a heading.
UNDERLINE = re.compile(r"^ {0,3}(?:=+|-+)[ \t]*$")
# The opening of a block a setext underline cannot turn into a heading: a list
# item, a table row or a quote, under which the line is a thematic break.
NOT_A_PARAGRAPH = re.compile(r"^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)|^ {0,3}[|>]")
EXPLICIT_ANCHOR = re.compile(r"""<a\s[^>]*?\b(?:id|name)\s*=\s*["']([^"']+)["']""", re.I)
MARKDOWN = (".md", ".markdown")


def flat(text: str) -> str:
    """The text with every run of whitespace collapsed to one space.

    ⛔ Here because a document is **wrapped**: a sentence quoted against one
    spans a line break, and a comparison that did not flatten both sides would
    report a sentence that is there as gone.
    """
    return " ".join(text.split())


def glob_regex(glob: str) -> re.Pattern[str]:
    """A governed-set glob, where `*` stops at a separator and `**` crosses one.

    ⛔ **Deliberately not the end-to-end register's semantics** -- § 15's
    consumer matches a case glob with the shell's own wildcards, where `*`
    crosses a separator -- and the difference is stated rather than left to be
    discovered: a
    governed set is a statement about *where* a project's documents live, so a
    wildcard that crossed a separator could not say *the root's own markdown and
    not a nested directory's* at all -- and a project writing `*.md` would
    silently govern every markdown file in its tree, the skills and the vendored
    ones among them.
    """
    out: list[str] = []
    index = 0
    while index < len(glob):
        char = glob[index]
        if glob.startswith("**/", index):
            out.append(r"(?:[^/]+/)*")
            index += 3
        elif glob.startswith("**", index):
            out.append(r".*")
            index += 2
        elif char == "*":
            out.append(r"[^/]*")
            index += 1
        elif char == "?":
            out.append(r"[^/]")
            index += 1
        else:
            out.append(re.escape(char))
            index += 1
    return re.compile("^" + "".join(out) + "$")


def governed(path: str, globs: Iterable[str]) -> bool:
    return any(glob_regex(glob).match(path) for glob in globs)


def fences(text: str) -> tuple[frozenset[int], tuple[int, str] | None]:
    """The line numbers inside a fenced block, and whether one was left open.

    Returned as the pair, because an unclosed fence is one of the checks and the
    scan that finds it is the scan every other check needs anyway.
    """
    inside: set[int] = set()
    open_at: tuple[int, str] | None = None
    lines = text.splitlines()
    for number, line in enumerate(lines, 1):
        found = FENCE.match(line)
        if found and open_at is None:
            open_at = (number, _group(found, "delim"))
            continue
        if found and open_at is not None:
            # ⛔ A closing delimiter is at least as long as the opening one and
            # of the same character, which is the format's own rule: a ``` line
            # inside a ~~~ block is content, and treating it as a close would
            # make every nested example read as prose.
            delim = _group(found, "delim")
            if delim[0] == open_at[1][0] and len(delim) >= len(open_at[1]):
                open_at = None
                continue
        if open_at is not None:
            inside.add(number)
    return frozenset(inside), open_at


def mentioned(text: str, path: str, named_as: str | None = None) -> bool:
    """Whether the text names this document, by its own spelling or by its path.

    ⛔ **`named_as` is the project's own spelling and the path is only the
    default.** ⚠️ **Measured on one of the two implementations this facet was
    read out of**: it refers to each of its eight role carriers by that
    carrier's **slug** and never by its filename, so matching on the path alone
    reported thirty of its declared edges as edges the text had dropped.

    The rest of this docstring is about the default form.

    ⛔ **The boundary is the whole of what makes a bare path usable as an edge**,
    and a plain substring test is wrong in exactly the case it is needed for. ⚠️
    **Measured against the implementation this property was read out of**: that
    project carries a root `CLAUDE.md`, a `tech/CLAUDE.md` and a
    `main_website-CLAUDE.md`, and it recognises the first with three lookbehinds
    of its own -- `(?<!tech/)`, `(?<!main_website/)`, `(?<!main_website-)`. A
    substring test reports an edge to the root file from every document that
    names either of the others.

    ⛔ **So the boundary reproduces those patterns and the facet declares no key
    for them**, which is what makes that project's rules expressible here
    without a special case: every one of its per-node lookbehinds is a leading
    path character.

    ⚠️ **A trailing `.` is admitted on purpose**: a mention at the end of a
    sentence is the commonest form of all, and refusing it would cost far more
    than the longer-path-with-the-same-prefix case it would catch.
    """
    if named_as:
        return re.search(named_as, text) is not None
    return re.search(
        r"(?<![\w/.\-])" + re.escape(path) + r"(?![\w/\-])", text
    ) is not None


def names(text: str, here: str, documents: Mapping[str, str | None]) -> set[str]:
    """Every governed document this text names, by link target or by its spelling.

    ⛔ Both forms, because either alone is half the edge: a project writes most
    of its references as links and some as a bare name in prose or in a listing,
    and a reader of one form reports the other as an edge the row invented.

    ⚠️ `documents` maps each document to its `named_as`, or to `None` where the
    row states none and the path is the spelling.
    """
    found: set[str] = set()
    for target in _findall(LINK, text):
        path = target.split("#", 1)[0]
        if not path or ABSOLUTE.match(path):
            continue
        resolved = os.path.normpath(os.path.join(os.path.dirname(here), path))
        if resolved in documents:
            found.add(resolved)
    for other, named_as in documents.items():
        if mentioned(text, other, named_as):
            found.add(other)
    found.discard(here)
    return found


def links(text: str) -> list[tuple[int, str]]:
    """Every link destination a renderer would follow, as (line number, destination).

    ⛔ **What a document shows is not what it links**: a destination inside a
    fence, a code span or an HTML comment is an example, and reading it as live
    refuses the prose that documents a link's own syntax. The shown spans are
    blanked character for character, so every line keeps its number.
    """
    inside, _open = fences(text)
    blanked = SHOWN.sub(_blank, text)
    out: list[tuple[int, str]] = []
    for number, line in enumerate(blanked.splitlines(), 1):
        if number in inside:
            continue
        for found in INLINE_LINK.finditer(line):
            out.append((number, _group(found, "angled") or _group(found, "bare")))
        definition = DEFINITION.match(line)
        if definition:
            out.append(
                (number, _group(definition, "angled") or _group(definition, "bare"))
            )
    return out


def slug(heading: str) -> str:
    """A heading's anchor, the way the code host derives it.

    ⛔ **One hyphen per space and no collapsing**: a heading carrying a dash
    between two spaces is answered with two hyphens, so a collapsing slug
    refuses a working link. A link inside a heading contributes its text, which
    is what the host renders.
    """
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", heading)
    text = re.sub(r"<[^>]+>", "", text).strip().lower().replace("`", "")
    text = re.sub(r"[^\w\s-]", "", text)
    return text.replace(" ", "-")


_ANCHORS: dict[str, frozenset[str]] = {}


def anchors(text: str) -> frozenset[str]:
    """Every fragment a document answers: its headings, and the anchors it writes.

    ⚠️ A repeated heading carries the host's `-1`, `-2` suffix, so a link to the
    second section of a title resolves and the first does not stand in for it.
    ⚠️ Both heading forms are read -- a `#` line, and a line underlined with `=`
    or `-` -- since a link into either is a link the host follows. A line inside
    the opening frontmatter is no heading, whatever follows it.

    ⛔ Cached, because one target is asked about once per link into it: uncached,
    this repository's own run spent 24 seconds slugging one surface again for
    each of its two thousand fragments. The cache is a plain mapping rather than
    `functools.lru_cache`, whose decorator the strict-typing gate cannot type.
    """
    cached = _ANCHORS.get(text)
    if cached is None:
        cached = _ANCHORS[text] = _anchors_of(text)
    return cached


def headings(text: str) -> list[tuple[int, int, str]]:
    """Every heading of a document: the line it starts on, its level, and its anchor.

    The line is counted from zero, and a heading underlined with `=` or `-`
    starts on the line above its underline. ⛔ **One derivation for the anchors
    a link is resolved against and the units a budget measures**, so a unit a
    baseline names by its anchor is the section a link to that anchor lands in.
    """
    inside, _open = fences(text)
    lines = text.splitlines()
    front: set[int] = set()
    if lines and lines[0].strip() == "---":
        for number, line in enumerate(lines[1:], 2):
            if line.strip() == "---":
                front.update(range(1, number + 1))
                break
    found: list[tuple[int, int, str]] = []
    seen: dict[str, int] = {}

    def add(start: int, level: int, title: str) -> None:
        base = slug(title)
        nth = seen.get(base, 0)
        seen[base] = nth + 1
        found.append((start, level, base if nth == 0 else f"{base}-{nth}"))

    for number, line in enumerate(lines, 1):
        if number in inside or number in front:
            continue
        heading = HEADING.match(line)
        if heading:
            add(number - 1, len(_group(heading, 1)), _group(heading, 2))
            continue
        above = lines[number - 2] if number > 1 else ""
        if UNDERLINE.match(line) and above.strip() and number - 1 not in inside \
                and number - 1 not in front and not HEADING.match(above) \
                and not UNDERLINE.match(above) \
                and not above.lstrip().startswith(("|", ">", "- ", "* ", "+ ")):
            add(number - 2, 1 if line.strip().startswith("=") else 2, above)
    return found


def _anchors_of(text: str) -> frozenset[str]:
    """`anchors`, uncached."""
    found = {anchor for _start, _level, anchor in headings(text)}
    blanked = SHOWN.sub(_blank, text)
    found.update(anchor.lower() for anchor in _findall(EXPLICIT_ANCHOR, blanked))
    return frozenset(found)


class _Row(TypedDict):
    may_name: list[str] | None
    derived_from: list[str]


class Row(_Row, total=False):
    """One document's row of the graph, as the checks read it."""

    named_as: str | None


class Diagrams(TypedDict):
    """The `box_diagrams` block, as the checks read it."""

    held: bool
    exempt: list[Block]


class Base(TypedDict):
    """What the budget is compared with, read at the ref the change merges into."""

    name: str
    # The budget the configuration at the base states, `None` where it states
    # none -- which makes this change's budget a seed (§ 38).
    budget: Block | None
    # Each baselined file's text at the base, `None` where it is not there.
    texts: dict[str, str | None]
    # What stopped the base being read. ⛔ Never read as a base stating no
    # budget: that would admit any seed against a base nobody looked at.
    unread: str | None


class Subject:
    """The governed documents, the graph and the lists, in memory.

    A copy is a copy: the plants below mutate it rather than the working tree, so
    a self-test leaves no file behind in the checkout it ran in.
    """

    def __init__(self, root: str, facet: Block, tracked: Iterable[str],
                 text: Mapping[str, str | Exception]) -> None:
        self.root = root
        self.files = _texts(facet.get("files"))
        self.entry_points = _texts(facet.get("entry_points"))
        self.rows: dict[str, Row] = {
            _text(row["document"]): {
                # ⛔ `None` is kept as `None`: it is a third state, the edge
                # this project does not enforce for that document, and a reader
                # that coerced it to `[]` would turn the strictest rule in the
                # facet on for a project that declared no graph at all.
                "may_name": (
                    None if row.get("may_name") is None
                    else _texts(row.get("may_name"))
                ),
                "derived_from": _texts(row.get("derived_from")),
                "named_as": _named_as(row.get("named_as")),
            }
            for row in _blocks(facet.get("graph"))
        }
        self.forbidden = [dict(entry) for entry in _blocks(facet.get("forbidden"))]
        self.quoted = [dict(entry) for entry in _blocks(facet.get("quoted"))]
        # ⛔ `None` where the project states no run length: the copy report is
        # then off, and no length is defaulted here (§ 38).
        copied = facet.get("copied_words")
        self.copied_words: int | None = (
            copied if isinstance(copied, int) and not isinstance(copied, bool) else None
        )
        # ⛔ Absent is `[]`: omitting the key exempts nothing, which is the
        # strict direction and the only one a default may take here (§ 38).
        self.exempt = _texts(facet.get("exempt_targets"))
        # ⛔ `None` where the project states no block, kept apart from a block
        # reading `held: false` only so a run can say which; both hold nothing.
        diagrams = _block(facet.get("box_diagrams"))
        self.box_diagrams: Diagrams | None = (
            None if facet.get("box_diagrams") is None
            else {
                "held": bool(diagrams.get("held")),
                "exempt": [dict(e) for e in _blocks(diagrams.get("exempt"))],
            }
        )
        # ⛔ `None` where the project states no budget: the run prints the
        # footprint and refuses no size (§ 38).
        self.budget: Block | None = (
            None if facet.get("budget") is None else _block(facet.get("budget"))
        )
        self.base: Base = {"name": "", "budget": None, "texts": {}, "unread": None}
        # What each always-loaded command printed, or what stopped it.
        self.printed: dict[str, str | Exception] = {}
        self.tracked = sorted(tracked)
        self.text = dict(text)

    @property
    def diagrams_held(self) -> bool:
        return bool(self.box_diagrams and self.box_diagrams["held"])

    @property
    def set_now(self) -> list[str]:
        """The tracked files the globs govern, which is the set every check is over."""
        return [path for path in self.tracked if governed(path, self.files)]

    def is_entry(self, path: str) -> bool:
        return any(glob_regex(glob).match(path) for glob in self.entry_points)

    @property
    def spellings(self) -> dict[str, str | None]:
        """Each document in the graph or the governed set, to how prose names it."""
        found: dict[str, str | None] = {path: None for path in self.set_now}
        for path, row in self.rows.items():
            found[path] = row.get("named_as")
        return found

    @property
    def enforced(self) -> list[str]:
        """The governed documents whose row states an enforced edge.

        ⛔ The three graph checks are over these and no others. Where there are
        none they return nothing and `warnings` is what says the graph half holds
        nothing -- a project that enforces no edge is a legitimate configuration,
        so what it is owed is the disclosure rather than a permanent red.
        """
        return [
            path for path in self.set_now
            if path in self.rows and self.rows[path]["may_name"] is not None
        ]

    @property
    def unenforced(self) -> list[str]:
        """The governed documents whose row states `may_name: null`.

        ⛔ **A document with no row at all is not one of these**, and the two were
        measured collapsed: keyed on a missing row reading as `null`, a document
        the graph had never declared was reported as one this project *decided*
        not to enforce -- and a tree where no document had a row at all was
        reported as one where every row states `null`. Both are a different
        fault, and check 1 is what reports it.
        """
        return [
            path for path in self.set_now
            if path in self.rows and self.rows[path]["may_name"] is None
        ]

    @property
    def indexed(self) -> set[str]:
        """Every path a link may resolve to: each tracked file and each directory above one.

        ⛔ **The index and not the disk**, for the reason the governed set is read
        from it: a file nobody added is a link target the host does not serve.
        """
        found = set(self.tracked)
        for path in self.tracked:
            parts = path.split("/")[:-1]
            for depth in range(1, len(parts) + 1):
                found.add("/".join(parts[:depth]))
        return found

    def read(self, path: str) -> str | Exception:
        return self.text.get(path, FileNotFoundError("not in the index"))

    def read_target(self, path: str) -> str | Exception:
        """A link target's text: the governed set's copy, or the file itself.

        A markdown target the globs do not govern is still a target whose
        headings a fragment names, so it is read from the tree rather than held
        to nothing.
        """
        if path in self.text:
            return self.text[path]
        try:
            with open(os.path.join(self.root, path), encoding="utf-8") as handle:
                return handle.read()
        except (OSError, UnicodeDecodeError) as exc:
            return exc

    def copy(self) -> "Subject":
        clone = Subject.__new__(Subject)
        clone.root, clone.files = self.root, list(self.files)
        clone.entry_points = list(self.entry_points)
        clone.rows = {doc: row.copy() for doc, row in self.rows.items()}
        clone.forbidden = [dict(entry) for entry in self.forbidden]
        clone.quoted = [dict(entry) for entry in self.quoted]
        clone.copied_words = self.copied_words
        clone.exempt = list(self.exempt)
        clone.box_diagrams = (
            None if self.box_diagrams is None
            else {
                "held": self.box_diagrams["held"],
                "exempt": [dict(e) for e in self.box_diagrams["exempt"]],
            }
        )
        clone.budget = copy.deepcopy(self.budget)
        clone.base = copy.deepcopy(self.base)
        clone.printed = dict(self.printed)
        clone.tracked, clone.text = list(self.tracked), dict(self.text)
        return clone


def _named_as(value: Value) -> str | None:
    """A row's own spelling, `None` where it states none and the path is the spelling."""
    return value if isinstance(value, str) else None


def read_subject(root: str, facet: Block) -> Subject:
    """The subject read off one tree: the index, and each governed file's text."""
    out = subprocess.run(
        ["git", "-C", root, "ls-files"], capture_output=True, text=True,
    )
    tracked = sorted(path for path in out.stdout.split("\n") if path)
    files = _texts(facet.get("files"))
    text: dict[str, str | Exception] = {}
    for path in tracked:
        if not governed(path, files):
            continue
        try:
            with open(os.path.join(root, path), encoding="utf-8") as handle:
                text[path] = handle.read()
        except (OSError, UnicodeDecodeError) as exc:
            # ⛔ A tracked file missing from the tree, or one that is not text, is
            # a problem this check reports -- never a traceback out of the command
            # a workflow runs. A file deleted without `git rm` is the common one.
            text[path] = exc
    subject = Subject(root, facet, tracked, text)
    if subject.budget is not None:
        read_budget(subject, root)
    return subject


# --- the checks -------------------------------------------------------------


def check_every_governed_document_has_a_row(subject: Subject) -> list[str]:
    """The governed set against the graph, both ways, and the files behind it.

    ⛔ A tracked document the globs govern and no row declares is the one that
    matters: a new store of prose is exactly the thing that quietly becomes a
    second authority, and a graph that does not know about it never checks it at
    all. ⚠️ **Not a skip** -- the permissive reading is what leaves it unheld.
    """
    if not subject.set_now:
        return [
            "the globs this project states govern no tracked file, so every check "
            "here passes for a reason that has nothing to do with the documents. "
            f"The globs are {subject.files}; the index was read with `git ls-files`, "
            "so a document is governed only once it is indexed."
        ]
    problems: list[str] = []
    for path in subject.set_now:
        if path not in subject.rows:
            problems.append(
                f"{path}: is governed by {subject.files} and no row of `documents.graph` "
                "declares it, so it sits outside the graph and nothing holds it. Give it "
                "a row, which is a decision about where it sits, or narrow the globs."
            )
        text = subject.read(path)
        if isinstance(text, Exception):
            problems.append(
                f"{path}: is governed and could not be read ({text}). A document the "
                "sweep cannot open is unheld, which is the one state this check may not "
                "report as green."
            )
    for document in sorted(subject.rows):
        if document not in subject.set_now:
            problems.append(
                f"{document}: has a row of `documents.graph` and is not a governed "
                "tracked file. Every assertion over a document that moved otherwise "
                "reports green, which is the same failure from the other side."
            )
    return problems


def check_a_document_names_only_what_its_row_allows(subject: Subject) -> list[str]:
    """The enforced edge, in the direction a filename appearing is the defect.

    ⛔ An empty row may name nothing at all, and that is where the teeth are: a
    filename in such a document is an edge running the wrong way.
    """
    # ⛔ Where nothing is enforced this check holds nothing, and what it owes is
    # the **disclosure** rather than a red: a project that declares no reference
    # graph is a legitimate configuration -- one of the two this facet was read
    # out of is exactly that -- and a permanent red is not a check. `warnings`
    # below says so on every run.
    problems: list[str] = []
    documents = subject.spellings
    for path in subject.enforced:
        text = subject.read(path)
        if isinstance(text, Exception):
            continue
        allowed = set(subject.rows[path]["may_name"] or ())
        for named in sorted(names(text, path, documents) - allowed):
            problems.append(
                f"{path}: names {named!r}, which its `may_name` row does not allow"
                + (
                    " -- and that row is empty, so this document may name no other "
                    "document at all."
                    if not allowed
                    else f". It may name: {sorted(allowed)}."
                )
            )
    return problems


def check_a_row_names_only_edges_the_text_carries(subject: Subject) -> list[str]:
    """The enforced edge, in the direction nothing else reports.

    ⛔ Held because one direction is half a check: without this, a row stating an
    edge the text has dropped stays green for ever, and the graph goes on being
    read as the document's own contents.
    """
    problems: list[str] = []
    documents = subject.spellings
    for path in subject.enforced:
        text = subject.read(path)
        if isinstance(text, Exception):
            continue
        carried = names(text, path, documents)
        for named in subject.rows[path]["may_name"] or ():
            if named not in carried:
                problems.append(
                    f"{path}: its `may_name` row states {named!r} and the text does not "
                    "name it. A row's edge the document dropped is a graph that no longer "
                    "describes the documents -- delete the edge, or restore the reference."
                )
    return problems


def check_every_document_is_reachable(subject: Subject) -> list[str]:
    """Reachability from an entry point, which no per-file check can see.

    ⛔ Entry points are a **list** rather than one root, because a document
    addressed by name from outside the prose is arrived at without any document
    naming it -- a role carrier loaded by a harness being the measured case.
    """
    if subject.set_now and not subject.enforced:
        # ⛔ With no edge enforced anywhere there is no graph to walk at all, so
        # every governed document would be reported unreachable -- one state
        # reported as many findings. The disclosure is `warnings`'s.
        return []
    reached: set[str] = set()
    frontier: list[str] = []
    for path in subject.set_now:
        if subject.is_entry(path):
            reached.add(path)
            frontier.append(path)
    while frontier:
        path = frontier.pop()
        row = subject.rows.get(path)
        for named in (row["may_name"] if row else None) or ():
            if named not in reached:
                reached.add(named)
                frontier.append(named)
    problems: list[str] = []
    if not reached and subject.set_now:
        problems.append(
            f"no governed document matches an entry point. The entry points are "
            f"{subject.entry_points}, so nothing is a starting place and every document "
            "below is unreachable for that one reason."
        )
    for path in subject.set_now:
        if path not in reached:
            problems.append(
                f"{path}: is governed and no entry point reaches it by a `may_name` edge. "
                "A document nothing names and nothing addresses is a document no reader "
                "arrives at -- have something name it, or state it as an entry point and "
                "say why it is one."
            )
    return problems


def held_by(entry: Block,
            governed_now: list[str]) -> tuple[list[str], list[tuple[str, str, str]]]:
    """The governed documents one forbidding entry holds, and its globs that match nothing.

    ⛔ An entry stating neither `covers` nor `exempt` holds every governed
    document, which is the only default. ⚠️ An exemption is judged against what
    the entry would otherwise hold rather than against the whole governed set,
    so an exempt glob outside `covers` is reported rather than read as an
    exemption that did its job.
    """
    stale: list[tuple[str, str, str]] = []
    covers = entry.get("covers")
    if covers is None:
        candidates = list(governed_now)
    else:
        candidates = []
        for at, glob in enumerate(_texts(covers)):
            matched = [path for path in governed_now if glob_regex(glob).match(path)]
            if not matched:
                stale.append((f"covers[{at}]", glob, "no governed document"))
            candidates.extend(path for path in matched if path not in candidates)
    held = list(candidates)
    for at, item in enumerate(_blocks(entry.get("exempt"))):
        glob = _text(item.get("glob"))
        matched = [path for path in candidates if glob_regex(glob).match(path)]
        if not matched:
            stale.append((f"exempt[{at}].glob", glob, "no document this entry holds"))
        held = [path for path in held if path not in matched]
    # ⛔ Every glob may match and the entry still hold nothing, where its
    # exemptions take out all it covers -- the same scope holding nothing,
    # reached through globs each of which is live.
    if candidates and not held:
        globs = ", ".join(str(item.get("glob")) for item in _blocks(entry.get("exempt")))
        stale.append(("exempt", globs, "every document this entry would hold"))
    return sorted(held), stale


def check_every_link_resolves(subject: Subject) -> list[str]:
    """Every relative link in a governed document reaching something the index holds.

    ⛔ Computed: the target is resolved against the index and the fragment
    against the target's own headings, so no reword of the link text reaches it.
    ⛔ **An address outside the repository is not fetched** -- it names a host
    this check has no business asking, and a network read would make the verdict
    a fact about the day it ran. ⚠️ Two fragments are accepted unresolved: a line
    range, which the host answers and no heading carries, and one on a file that
    is not markdown, which has no headings to hold it to.
    """
    problems: list[str] = []
    present = subject.indexed
    for path in subject.set_now:
        text = subject.read(path)
        if isinstance(text, Exception):
            continue
        for number, destination in links(text):
            if not destination or ABSOLUTE.match(destination) \
                    or destination.startswith("//"):
                continue
            target, _hash, fragment = destination.partition("#")
            target, fragment = unquote(target), unquote(fragment)
            if not target:
                resolved = path
            elif target.startswith("/"):
                resolved = os.path.normpath(target.lstrip("/") or ".")
            else:
                resolved = os.path.normpath(os.path.join(os.path.dirname(path), target))
            where = f"{path}:{number}: links to {destination!r}"
            # ⚠️ A link climbing out of the repository needs no arm of its own:
            # it resolves to a `../` path no index holds, and is reported below.
            # ⚠️ A link to an exempt directory itself is exempt: `site/**`
            # covers `site/`, which is the directory a generated index sits in.
            if resolved == "." or governed(resolved, subject.exempt) \
                    or governed(resolved + "/", subject.exempt):
                continue
            if resolved not in present:
                problems.append(
                    f"{where}, which resolves to {resolved!r}, and the index holds no file "
                    "or directory there. Restore the target, correct the link, or -- for a "
                    "file the build generates -- exempt it in `documents.exempt_targets`."
                )
                continue
            if not fragment or A_LINE_RANGE.match(fragment) \
                    or not resolved.lower().endswith(MARKDOWN):
                continue
            body = subject.read_target(resolved)
            if isinstance(body, Exception):
                problems.append(
                    f"{where}, and {resolved!r} could not be read ({body}), so whether it "
                    f"carries {fragment!r} is unanswered rather than passed."
                )
                continue
            if fragment.lower() not in anchors(body):
                problems.append(
                    f"{where}, and {resolved!r} carries no heading or anchor whose slug is "
                    f"{fragment!r}. A heading renamed or removed leaves every link into it "
                    "landing at the top of the document."
                )
    return problems


def check_no_forbidden_name_appears(subject: Subject) -> list[str]:
    """The forbidding kind, over the governed set, each entry as the project wrote it."""
    problems: list[str] = []
    for index, entry in enumerate(subject.forbidden):
        pattern = _text(entry.get("pattern"))
        try:
            compiled = re.compile(pattern)
        except re.error as exc:
            # ⛔ A pattern that cannot be evaluated is reported rather than
            # treated as matching nothing: that is how a typo becomes an
            # assertion that can never fail again.
            problems.append(
                f"documents.forbidden[{index}]: {pattern!r} is not a usable expression "
                f"({exc}), so this check could not be evaluated at all. A pattern that "
                "does not compile is never *no match*."
            )
            continue
        held, stale = held_by(entry, subject.set_now)
        for where, glob, what in stale:
            problems.append(
                f"documents.forbidden[{index}].{where}: {glob!r} matches {what}, so "
                "this scope holds nothing it says it holds. A scope that went stale "
                "when a file moved is never read as the entry having nothing to find."
            )
        for path in held:
            text = subject.read(path)
            if isinstance(text, Exception):
                continue
            for number, line in enumerate(text.splitlines(), 1):
                if compiled.search(line):
                    problems.append(
                        f"{path}:{number}: carries {pattern!r}, which this project "
                        f"forbids: {' '.join(str(entry.get('reason')).split())}"
                    )
    return problems


def delimiters(line: str) -> int:
    """The cell delimiters in a row, which is every `|` the table's own grammar reads.

    ⛔ **An escaped `\\|` is one character of a cell and not a delimiter**, and
    this is the arm the obvious count gets wrong. ⚠️ **Measured on this
    repository's own decision record, on this check's first real run**: a ruling
    whose cell carries `` `high \\| medium \\| low` `` was reported as a row with
    two cells too many, while the document renders exactly as its author wrote
    it. The implementation this property was read out of counts the raw
    character and has the same defect.

    ⚠️ A doubled backslash is a literal backslash, so the pipe after it *is* a
    delimiter -- counted by consuming the escape rather than by looking back one
    character, which is what makes that case come out right.
    """
    found, index = 0, 0
    while index < len(line):
        char = line[index]
        if char == "\\":
            index += 2
            continue
        if char == "|":
            found += 1
        index += 1
    return found


def cells(line: str) -> int:
    """The cells a row carries, with the optional closing delimiter discounted.

    ⛔ **The closing `|` is optional in the format and a raw delimiter count
    treats it as a cell.** ⚠️ Measured: a table whose last row is written
    `| one | two` -- two cells, no closing delimiter -- was reported ragged
    against the rows above it, while a renderer reads the two forms
    identically. ⚠️ Whether the last character *is* a delimiter is asked by
    counting rather than by looking at it, so a row ending in an escaped `\\|`
    is not discounted.
    """
    found = delimiters(line)
    if line.endswith("|") and found > delimiters(line[:-1]):
        return found - 1
    return found


def _tables(text: str, inside: frozenset[int]) -> list[list[tuple[int, str]]]:
    """Every run of consecutive pipe lines outside a fence, each as [(number, line)]."""
    runs: list[list[tuple[int, str]]] = []
    current: list[tuple[int, str]] = []
    for number, line in enumerate(text.splitlines(), 1):
        if number in inside:
            continue
        if line.lstrip().startswith("|"):
            current.append((number, line.rstrip()))
            continue
        if current:
            runs.append(current)
            current = []
    if current:
        runs.append(current)
    return runs


def check_a_table_keeps_its_shape(subject: Subject) -> list[str]:
    """Every row of a table carrying the same number of cells.

    ⛔ Computed, and the kind is the point: a row short of a cell renders with
    every value after the gap under the wrong column, which no forbidding check
    could express -- there is nothing to ban.
    """
    problems: list[str] = []
    for path in subject.set_now:
        text = subject.read(path)
        if isinstance(text, Exception):
            continue
        inside, _open = fences(text)
        for run in _tables(text, inside):
            # ⛔ A run of one line has nothing to compare, so the shape check is
            # silent about it and the **block** check is what reports it: a lone
            # line of pipes carries no delimiter row. ⚠️ Its plant is therefore
            # in that check and not here, which is where the first form of this
            # file put a green-side plant that no mutation of this guard decided.
            if len(run) < 2:
                continue
            widths = {cells(line) for _n, line in run}
            if len(widths) != 1:
                problems.append(
                    f"{path}:{run[0][0]}-{run[-1][0]}: the rows of this table carry "
                    f"{sorted(widths)} cell delimiters. A row short of a cell takes the "
                    "next column's value, and the table reads as consistent."
                )
    return problems


def check_a_table_row_keeps_its_table(subject: Subject) -> list[str]:
    """A line of pipes that is a paragraph, which is the measured hole.

    ⚠️ Measured on this repository: a ruling appended after the blank line that
    ends a table was answered `<p>| 32 | … |</p>` by the host's own renderer
    while every check over that document was green -- each of them holding a
    line, or holding the document against the surface, and none its blocks.

    ⛔ The defect is the **absence** of a delimiter row under a line that begins
    a table, so there is no name and no pattern to forbid: this is the kind a
    forbidding check cannot express.
    """
    problems: list[str] = []
    for path in subject.set_now:
        text = subject.read(path)
        if isinstance(text, Exception):
            continue
        inside, _open = fences(text)
        for run in _tables(text, inside):
            if any(DELIMITER.match(line) for _n, line in run):
                continue
            problems.append(
                f"{path}:{run[0][0]}" + (f"-{run[-1][0]}" if len(run) > 1 else "")
                + ": this run of pipe lines carries no delimiter row, so a renderer "
                "reads it as a paragraph with its pipes showing rather than as a table. "
                "A row separated from its own table by a blank line is the measured case."
            )
    return problems


def check_no_document_leaves_a_fence_open(subject: Subject) -> list[str]:
    """An unclosed fence, which stops every check after it seeing prose at all."""
    problems: list[str] = []
    for path in subject.set_now:
        text = subject.read(path)
        if isinstance(text, Exception):
            continue
        _inside, open_at = fences(text)
        if open_at:
            number, delim = open_at
            problems.append(
                f"{path}:{number}: opens a {delim!r} fence that never closes, so every "
                "line after it is read as code -- by a renderer, and by every check over "
                "this document that skips fenced lines."
            )
    return problems


def check_a_quoted_sentence_is_still_in_its_document(subject: Subject) -> list[str]:
    """The kind that does not work, performed as the project configured it.

    ⛔ Its warning is emitted on every run whatever this returns, by
    `warnings` below: what a project is owed here is the disclosure, not a
    refusal to run the check it asked for.
    """
    problems: list[str] = []
    for index, entry in enumerate(subject.quoted):
        document, sentence = entry.get("document"), _text(entry.get("sentence"))
        text = subject.read(_text(document))
        if isinstance(text, Exception):
            problems.append(
                f"documents.quoted[{index}]: {document!r} could not be read ({text}), so "
                "the sentence quoted against it was compared with nothing."
            )
            continue
        # ⛔ **Both sides flattened, because a document is hard-wrapped.** ⚠️
        # Measured on this very facet: a sentence present in a document that
        # wraps at a stated column spans a line break, so a raw substring test
        # reports it missing -- which this kind then reads as the claim having
        # been reworded away. A quoting check that cannot find a sentence that
        # is there is worse than the kind's own failure modes.
        if flat(sentence) not in flat(text):
            problems.append(
                f"{document}: no longer carries the quoted sentence "
                f"{sentence[:60]!r}. ⚠️ Read this as the kind says: the document may have "
                "been reworded without the claim changing, in which case the entry is "
                "what is wrong."
            )
    return problems


# --- box diagrams ------------------------------------------------------------
#
# ⛔ The arms of a box-drawing character are read off its **Unicode name** and
# never tabulated: the block names every character by the directions it reaches
# -- `BOX DRAWINGS LIGHT DOWN AND RIGHT`, `... VERTICAL AND HORIZONTAL`,
# `... DOWN SINGLE AND RIGHT DOUBLE` -- so the light, heavy, double, arc and
# mixed forms are one rule, and a table here would be a second statement of the
# block free to disagree with it.

ARM_WORDS = {
    "UP": {"up"}, "DOWN": {"down"}, "LEFT": {"left"}, "RIGHT": {"right"},
    "VERTICAL": {"up", "down"}, "HORIZONTAL": {"left", "right"},
}
OPPOSITE = {"up": "down", "down": "up", "left": "right", "right": "left"}
STEP = {"up": (-1, 0), "down": (1, 0), "left": (0, -1), "right": (0, 1)}


def arms(char: str) -> frozenset[str]:
    """The directions a character reaches, empty for anything that is not a line.

    ⚠️ An arrowhead is outside the block and carries no arm, so it reads as text:
    a tip touching a junction and a tail leaving one are each drawn correctly,
    and no direction an arrowhead could be given would tell them apart.
    """
    if not "\u2500" <= char <= "\u257f":
        return frozenset()
    found: set[str] = set()
    for word in unicodedata.name(char, "").split():
        found |= ARM_WORDS.get(word, set())
    return frozenset(found)


def is_junction(char: str) -> bool:
    """A corner, a tee or a cross: a box character reaching both ways at once.

    ⛔ **Only these are held.** A straight run and a half line may end where the
    drawing does -- a tree listing's `├── name` ends every horizontal run in a
    space -- while a corner's arm meeting nothing is the misalignment itself.
    """
    found = arms(char)
    return bool(found & {"up", "down"}) and bool(found & {"left", "right"})


def width(char: str) -> int:
    """A character's display width: two where East Asian wide, none where it marks.

    ⛔ **Display width and not code points**, which is the whole of why a box
    that looks aligned in its author's editor is not: a wide character takes two
    columns, so a row carrying one is one column longer on screen per character
    than its code point count says.

    ⚠️ An ambiguous-width character -- `→`, `▶`, the box characters themselves --
    counts one, as a terminal outside an East Asian locale draws it.
    """
    if unicodedata.combining(char) or unicodedata.category(char) in ("Mn", "Me", "Cf"):
        return 0
    if unicodedata.east_asian_width(char) in ("W", "F"):
        return 2
    return 1


def grid(line: str) -> dict[int, str]:
    """Each display column of a line, to the character drawn there.

    The second column of a wide character maps to `""`, which carries no arm: a
    junction whose arm lands on half of a wide character meets nothing.
    """
    cells: dict[int, str] = {}
    column = 0
    for char in line:
        if char == "\t":
            column += 8 - column % 8
            continue
        size = width(char)
        if size == 0:
            continue
        cells[column] = char
        for extra in range(1, size):
            cells[column + extra] = ""
        column += size
    return cells


def diagram_blocks(text: str) -> list[list[tuple[int, str]]]:
    """Every fenced block carrying a box-drawing character, as [(number, line)].

    ⛔ **Fenced, and carrying one at all**: a block drawn in ASCII is not read,
    and neither is a box character in running prose -- each is outside what the
    rule is about rather than a diagram that passed.

    ⛔ **The blocks are the runs of `fences`'s own lines**, never a second scan:
    which delimiter closes which is that function's rule, and a copy of it here
    would be free to disagree about a nested example. Two blocks are told apart
    by the delimiter lines between them, which `fences` leaves out.
    """
    inside, _open = fences(text)
    lines = text.splitlines()
    blocks: list[list[tuple[int, str]]] = []
    current: list[tuple[int, str]] = []
    for number in sorted(inside):
        if current and number != current[-1][0] + 1:
            blocks.append(current)
            current = []
        current.append((number, lines[number - 1]))
    if current:
        blocks.append(current)
    return [
        block for block in blocks
        if any(arms(char) for _n, line in block for char in line)
    ]


def misalignments(
    block: list[tuple[int, str]],
) -> list[tuple[int, int, str, str, str | None]]:
    """Each junction arm in one block that meets no opposite arm, as (line, column, arm, met)."""
    rows = [grid(line) for _n, line in block]
    found: list[tuple[int, int, str, str, str | None]] = []
    for index, cells in enumerate(rows):
        for column, char in sorted(cells.items()):
            if not char or not is_junction(char):
                continue
            for arm in sorted(arms(char)):
                d_row, d_col = STEP[arm]
                at = index + d_row
                met = rows[at].get(column + d_col, " ") if 0 <= at < len(rows) else None
                if not meets_nothing(met, arm):
                    continue
                found.append((block[index][0], column + 1, char, arm, met))
    return found


def meets_nothing(met: str | None, arm: str) -> bool:
    """Whether what a junction's arm lands on leaves that arm drawn to nothing.

    ⛔ **Text is a label and not a defect.** ⚠️ The measured case is `tree`'s own
    output, which puts each nested `└` under the first letter of its parent's
    name and the first `├` under the root's: read strictly, every listing it
    prints is red. What is a misalignment is the arm landing on a space, past
    the block's edge, on either column of a wide character -- where a box drawn
    by code point count puts its corner -- or on a line that does not reach back.
    """
    if met is None or met == "" or met == " ":
        return True
    # ⛔ **Either column of a wide character, and not only its second.** ⚠️
    # Measured on this check's own plant: a box drawn by code point count around
    # two wide characters puts its corner over the *first* column of the second
    # one, which the text arm below then read as a label -- so the one defect
    # display width exists to find went green. A listing that names a file in
    # wide characters and draws a line to it is the cost, and `exempt` is where
    # such a block is named.
    if width(met) == 2:
        return True
    reached = arms(met)
    if reached:
        return OPPOSITE[arm] not in reached
    return False


def check_a_box_diagram_keeps_its_edges(subject: Subject) -> list[str]:
    """Every junction of a box diagram meeting what it was drawn to, where held.

    ⛔ Computed: the defect is an arm meeting nothing, which has no name to
    forbid. Columns are display columns, and a red names the junction's line.
    """
    diagrams = subject.box_diagrams
    if not subject.diagrams_held or diagrams is None:
        return []
    problems: list[str] = []
    exemptions: list[tuple[int, Block, re.Pattern[str]]] = []
    for index, entry in enumerate(diagrams["exempt"]):
        try:
            exemptions.append((index, entry, re.compile(_text(entry.get("block")))))
        except re.error as exc:
            problems.append(
                f"documents.box_diagrams.exempt[{index}]: {entry.get('block')!r} is not "
                f"a usable expression ({exc}), so this exemption could not be evaluated. "
                "An exemption that does not compile is never *matches nothing*."
            )
    used: set[int] = set()
    for path in subject.set_now:
        text = subject.read(path)
        if isinstance(text, Exception):
            continue
        for block in diagram_blocks(text):
            body = "\n".join(line for _n, line in block)
            exempted = [
                index for index, entry, compiled in exemptions
                if entry.get("document") == path and compiled.search(body)
            ]
            if exempted:
                used.update(exempted)
                continue
            for number, column, char, arm, met in misalignments(block):
                what = (
                    "the edge of the block" if met is None
                    else "half of a wide character" if met == ""
                    else f"{met!r}"
                )
                problems.append(
                    f"{path}:{number}: the {char!r} at display column {column} reaches "
                    f"{arm} and meets {what}, which carries no arm back -- an edge or "
                    "corner of this diagram does not line up."
                )
    for index, entry, _compiled in exemptions:
        if index not in used:
            problems.append(
                f"documents.box_diagrams.exempt[{index}]: matches no diagram in "
                f"{entry.get('document')!r}. An exemption that outlived its diagram "
                "silently covers whatever is drawn there next -- remove it, or correct "
                "the expression."
            )
    return problems



# --- the budget (§ 38 → A document's size, held against a budget) -----------
#
# ⛔ **No size is written below.** Every target, ceiling and estimate is read off
# `documents.budget`, and the suite asserts that none of the functions named in
# `BUDGET_FUNCTIONS` carries a numeric literal: a number here would be a
# judgement copied out of the configuration that states it.


class Unreadable(Exception):
    """A base, a file or a command the budget needed and could not read."""


# How the branch a change is against is derived where the run's event names
# none. `None` in a rendered copy, which runs on a pull-request event; the
# toolkit's own copy sets the claim carrier's derivation below the sentinel.
DERIVE_BASE: Optional[Callable[[str], str]] = None

# How the budget at a base is read. `None` in a rendered copy, which reads its
# own text at the base, since its facet is rendered into it; the toolkit's own
# copy reads the configuration at the base below the sentinel.
BUDGET_AT: Optional[Callable[[str, str], Optional[Block]]] = None


def _git(root: str, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(["git", "-C", root, *args], capture_output=True, text=True,
                          check=False)


def integration(root: str) -> str:
    """The branch this change is against: the event's, else the derivation's."""
    stated = os.environ.get("GITHUB_BASE_REF")
    if stated:
        return stated[len("refs/heads/"):] if stated.startswith("refs/heads/") else stated
    if DERIVE_BASE is None:
        raise Unreadable(
            "this run states no base branch (`GITHUB_BASE_REF`) and this copy carries no "
            "derivation of one, so whether the change raises a ceiling is unread"
        )
    try:
        return DERIVE_BASE(root)
    except Exception as exc:  # the carrier names what it could not derive
        raise Unreadable(f"the integration branch could not be derived: {exc}") from exc


def merge_base(root: str, branch: str) -> str:
    """The merge base with that branch, which may be the head itself after a merge."""
    for ref in (f"origin/{branch}", branch):
        if _git(root, "rev-parse", "--verify", "--quiet", ref).returncode != 0:
            continue
        found = _git(root, "merge-base", ref, "HEAD")
        if found.returncode == 0 and found.stdout.strip():
            return found.stdout.strip()
    raise Unreadable(
        f"no merge base against `{branch}` could be found. In a run, fetch the history "
        "with depth 0; by hand, fetch the remote"
    )


def shown_at(root: str, base: str, path: str) -> str | None:
    """A file's text at the base, `None` where the base does not carry it."""
    # ⛔ `./`, so the path is read relative to `root` as `git ls-files` listed
    # it there, and not relative to the top of the repository.
    if _git(root, "cat-file", "-e", f"{base}:./{path}").returncode != 0:
        return None
    shown = _git(root, "show", f"{base}:./{path}")
    if shown.returncode != 0:
        raise Unreadable(f"{path} at {base} could not be read: {shown.stderr.strip()}")
    return shown.stdout


def rendered_budget_at(root: str, base: str) -> Optional[Block]:
    """The budget a rendered copy held at the base: its own `STATED`, read there.

    ⛔ The copy and not the configuration, since the checkout of an adopting
    repository holds this file and the documents and nothing else. A base that
    does not carry the copy states no budget.
    """
    here = os.path.abspath(__file__)
    top = _git(os.path.dirname(here), "rev-parse", "--show-toplevel").stdout.strip()
    if not top:
        raise Unreadable("this copy is not inside a repository, so its base is unread")
    text = shown_at(top, base, os.path.relpath(here, top).replace(os.sep, "/"))
    if text is None:
        return None
    for node in ast.parse(text).body:
        target = node.targets[0] if isinstance(node, ast.Assign) else (
            node.target if isinstance(node, ast.AnnAssign) else None)
        value = node.value if isinstance(node, (ast.Assign, ast.AnnAssign)) else None
        if isinstance(target, ast.Name) and target.id == "STATED" and value is not None:
            stated: object = ast.literal_eval(value)
            if isinstance(stated, dict):
                facet = _block(_block(stated).get("facet"))
                return None if facet.get("budget") is None else _block(facet.get("budget"))
    return None


def split_front(text: str) -> tuple[str, str]:
    """A file's leading frontmatter block and the body after it."""
    lines = text.splitlines(keepends=True)
    if lines and lines[0].strip() == "---":
        for number, line in enumerate(lines[1:], 1):
            if line.strip() == "---":
                return "".join(lines[:number + 1]), "".join(lines[number + 1:])
    return "", text


def size_of(text: str, per_token: int) -> tuple[int, int]:
    """Lines, and characters divided by the configured estimate, rounded down."""
    return len(text.splitlines()), len(text) // per_token


# The heading levels a unit is cut at: `##` and `###`.
UNIT_LEVELS = frozenset({2, 3})
# The level a rules file's units are named at, where a move to a file read on demand is proposed.
UNIT_LEVELS_TOP = min(UNIT_LEVELS)


def units(body: str) -> dict[str, str]:
    """Each `##` and `###` unit of a body, by its anchor, to its own text.

    A unit's own text runs from its heading to the next heading at level three
    or above, so a `####` below it is its own and a `###` below a `##` is not.
    """
    lines = body.splitlines(keepends=True)
    found = headings(body)
    out: dict[str, str] = {}
    for index, (start, level, anchor) in enumerate(found):
        if level not in UNIT_LEVELS:
            continue
        end = next((later for later, depth, _a in found[index + 1:]
                    if depth <= max(UNIT_LEVELS)), len(lines))
        out[anchor] = "".join(lines[start:end])
    return out


def _sizes(entry: Block, lines_key: str, tokens_key: str) -> tuple[int | None, int | None]:
    def one(key: str) -> int | None:
        value = entry.get(key)
        return value if isinstance(value, int) and not isinstance(value, bool) else None
    return one(lines_key), one(tokens_key)


def _over(size: tuple[int, int], limit: tuple[int | None, int | None]) -> bool:
    return any(bound is not None and measured > bound
               for measured, bound in zip(size, limit))


def _shown(limit: tuple[int | None, int | None]) -> str:
    lines, tokens = limit
    return (f"{'-' if lines is None else lines} lines / "
            f"{'-' if tokens is None else tokens} tokens")


def _named(path: str, unit: str | None) -> str:
    return path if unit is None else f"{path}#{unit}"


def _in_order(named: tuple[str, str | None]) -> tuple[str, str]:
    return named[0], named[1] or ""


def _entries(budget: Block | None) -> dict[tuple[str, str | None], Block]:
    found: dict[tuple[str, str | None], Block] = {}
    for entry in _blocks((budget or {}).get("baseline")):
        unit = entry.get("unit")
        found[(_text(entry.get("file")), unit if isinstance(unit, str) else None)] = entry
    return found


def _budgeted(subject: Subject) -> list[tuple[str, str | None, tuple[int, int],
                                              tuple[int | None, int | None]]]:
    """Every file and unit a class holds: its name, its size and its target."""
    budget = _block(subject.budget)
    per_token = budget.get("chars_per_token")
    if not isinstance(per_token, int) or isinstance(per_token, bool) or per_token < 1:
        raise Unreadable("`chars_per_token` is not a whole number above zero")
    measured: list[tuple[str, str | None, tuple[int, int], tuple[int | None, int | None]]] = []
    for held in _blocks(budget.get("classes")):
        whole = _sizes(held, "lines", "tokens")
        part = _sizes(held, "unit_lines", "unit_tokens")
        for path in subject.tracked:
            if not governed(path, _texts(held.get("files"))):
                continue
            text = subject.read(path)
            if isinstance(text, Exception):
                raise Unreadable(f"{path} could not be read: {text}")
            body = split_front(text)[1]
            if whole != (None, None):
                measured.append((path, None, size_of(body, per_token), whole))
            if part != (None, None):
                for anchor, own in units(body).items():
                    measured.append((path, anchor, size_of(own, per_token), part))
    return measured


def _on_a_match(text: str) -> bool:
    """Whether a rules file's frontmatter states `paths`, so the harness loads it on a match."""
    return any(line.split(":")[0].strip() == "paths" for line in split_front(text)[0].splitlines()
               if line[:1] not in (" ", "\t", "-"))


def _imports(path: str, text: str) -> list[str]:
    """Each file an `@` import of a rules file names, outside fences and code spans.

    Resolved relative to the importing file, as the harness resolves it (§ 38).
    """
    inside, _open = fences(text)
    found: list[str] = []
    for number, line in enumerate(text.splitlines(), 1):
        if number in inside:
            continue
        for match in IMPORT.finditer(CODE_SPAN.sub("", line)):
            named = _group(match, 1).rstrip(".")
            found.append(posixpath.normpath(posixpath.join(posixpath.dirname(path), named)))
    return found


def _rule(subject: Subject, path: str, seen: list[str]) -> tuple[int, list[str]]:
    """A rules file's characters with every tracked file its imports reach, and those files.

    ⛔ An import is counted toward the file that imports it, once in the whole total, whatever
    the depth: the harness loads it with that file and loads no file twice. A file already in
    `seen`, another rules file's import or a rules file of its own, is not counted again. An
    import naming no tracked file is not counted.
    """
    total, queue = 0, [path]
    counted: list[str] = []
    while queue:
        one = queue.pop(0)
        if one in seen or one not in subject.tracked:
            continue
        seen.append(one)
        text = subject.read_target(one)
        if isinstance(text, Exception):
            raise Unreadable(f"{one} could not be read: {text}")
        counted.append(one)
        total += len(text)
        queue.extend(_imports(one, text))
    return total, counted


def _rules(subject: Subject) -> list[tuple[str, int, list[str]]]:
    """Each rules file the harness loads whole: its path, characters and the imports counted."""
    loaded = _block(_block(subject.budget).get("always_loaded"))
    found: list[tuple[str, int, list[str]]] = []
    seen: list[str] = []
    for path in subject.tracked:
        if not governed(path, _texts(loaded.get("rules"))):
            continue
        text = subject.read_target(path)
        if isinstance(text, Exception):
            raise Unreadable(f"{path} could not be read: {text}")
        if _on_a_match(text) or path in seen:
            continue
        size, counted = _rule(subject, path, seen)
        found.append((path, size, counted[1:]))
    return found


def _largest_first(unit: tuple[str, int]) -> int:
    return -unit[1]


def _largest_rule_first(rule: tuple[str, int, list[str]]) -> int:
    return -rule[1]


def _sections(text: str) -> list[tuple[str, int]]:
    """Each `##` unit of a rules file with its characters, the largest first."""
    body = split_front(text)[1]
    lines = body.splitlines(keepends=True)
    found = headings(body)
    out: list[tuple[str, int]] = []
    for index, (start, level, anchor) in enumerate(found):
        if level != UNIT_LEVELS_TOP:
            continue
        end = next((later for later, depth, _a in found[index + 1:]
                    if depth <= UNIT_LEVELS_TOP), len(lines))
        out.append((anchor, len("".join(lines[start:end]))))
    return sorted(out, key=_largest_first)


def _to_move(subject: Subject, excess: int) -> list[str]:
    """Each rules file's size and the largest `##` units whose move covers an excess in tokens.

    ⛔ The units named are the fewest, largest first, that bring the total back by the excess,
    so no count of them is written here (§ 38).
    """
    per_token = _block(subject.budget).get("chars_per_token")
    per = per_token if isinstance(per_token, int) and per_token > 0 else 1
    said: list[str] = []
    try:
        rules = _rules(subject)
    except Unreadable:
        return said
    for path, size, _counted in sorted(rules, key=_largest_rule_first):
        text = subject.read_target(path)
        units_named: list[str] = []
        covered = 0
        for anchor, chars in _sections(text if isinstance(text, str) else ""):
            if covered // per >= excess:
                break
            units_named.append(f"{anchor} {chars // per}")
            covered += chars
        said.append(f"{path} is {size // per} tokens; its largest `##` units: "
                    + (", ".join(units_named) or "none")
                    + f". Move them into files read on demand, each with a line in {path} "
                    "saying when to read it")
    return said


def _loaded(subject: Subject) -> tuple[int, list[str]]:
    """The always-loaded total in characters, and each part making it up."""
    loaded = _block(_block(subject.budget).get("always_loaded"))
    total, parts = 0, []
    for path, size, counted in _rules(subject):
        total += size
        parts.append(f"{path} {size}" + (f" (with {', '.join(counted)})" if counted else ""))
    for path in subject.tracked:
        if governed(path, _texts(loaded.get("frontmatter"))):
            text = subject.read(path)
            if isinstance(text, Exception):
                raise Unreadable(f"{path} could not be read: {text}")
            front = split_front(text)[0]
            total += len(front)
            parts.append(f"{path} {len(front)}")
    for entry in _blocks(loaded.get("commands")):
        command = _text(entry.get("command"))
        printed = subject.printed.get(command, Unreadable("it was never run"))
        if isinstance(printed, Exception):
            raise Unreadable(f"`{command}` could not be read: {printed}")
        total += len(printed)
        parts.append(f"`{command}` {len(printed)}")
    return total, parts


def _sizes_read(subject: Subject) -> list[tuple[bool, str]]:
    """Each budget finding, `True` where it is a red and `False` where it is a recommendation.

    ⛔ A size above a target or a ceiling is recommended and never refused, so a target can
    never force an instruction out of a document (§ 38). What stays red is not a size: input
    that could not be read, a file two classes match, a governed document no class holds.
    """
    if subject.budget is None:
        return []
    try:
        measured = _budgeted(subject)
    except Unreadable as exc:
        return [(True, f"the budget could not be read: {exc}. ⛔ Never read as within "
                       "budget (§ 38).")]
    problems: list[tuple[bool, str]] = []
    entries = _entries(subject.budget)
    claimed: dict[tuple[str, str | None], int] = {}
    for path, unit, _size, _target in measured:
        claimed[(path, unit)] = claimed.get((path, unit), 0) + 1
    for path in sorted({path for (path, _unit), count in claimed.items() if count > 1}):
        problems.append((True, f"{path} is matched by more than one class, so which target "
                         "holds it is the order they are written in. Narrow a class's "
                         "`files`."))
    for path, unit, size, target in measured:
        entry = entries.get((path, unit))
        name = _named(path, unit)
        if entry is None:
            if _over(size, target):
                problems.append((False, f"{name} is {_shown(size)}, above its target of "
                                 f"{_shown(target)}, and the baseline names no ceiling for "
                                 "it."))
            continue
        ceiling = _sizes(entry, "lines", "tokens")
        if _over(size, ceiling):
            problems.append((False, f"{name} is {_shown(size)}, above its ceiling of "
                             f"{_shown(ceiling)} (target {_shown(target)})."))
        elif not _over(size, target):
            problems.append((False, f"{name} is {_shown(size)}, within its target of "
                             f"{_shown(target)}, so its entry can come off the baseline."))
    held = {(path, unit) for path, unit, _size, _target in measured}
    globs = [_texts(one.get("files")) for one in _blocks(_block(subject.budget).get("classes"))]
    # ⛔ A budget stating no class holds the always-loaded total alone, so no document is
    # reported for want of one (§ 38).
    for path in (subject.set_now if "classes" in _block(subject.budget) else []):
        if not any(governed(path, files) for files in globs):
            problems.append((True, f"{path} is a governed document and no class of the budget "
                             "holds it, so it has no target. Add it to a class's `files`."))
    for key in sorted(entries, key=_in_order):
        if key not in held:
            problems.append((False, f"the baseline names {_named(*key)}, which no class holds "
                             "to a target: the file or the heading is gone, or its class "
                             "states no target of that kind. The entry can be removed."))
    loaded = _block(subject.budget).get("always_loaded")
    if loaded is not None:
        try:
            total, parts = _loaded(subject)
        except Unreadable as exc:
            return problems + [(True, f"the always-loaded total could not be read: {exc}. "
                                "⛔ Never read as within budget (§ 38).")]
        per_token = _block(subject.budget).get("chars_per_token")
        tokens = total // per_token if isinstance(per_token, int) else total
        loaded_ceiling = _block(loaded).get("tokens")
        if isinstance(loaded_ceiling, int) and tokens > loaded_ceiling:
            problems.append((False, f"the always-loaded total is {tokens} tokens, above its "
                             f"ceiling of {loaded_ceiling}; it is made up of "
                             + ", ".join(parts) + " characters." + "".join(
                                 f" {said}." for said in _to_move(subject,
                                                                  tokens - loaded_ceiling))))
    return problems



def check_a_document_keeps_its_budget(subject: Subject) -> list[str]:
    """The budget's reds, none of them a size: unreadable input, a file two classes match,
    a governed document no class holds (§ 38)."""
    return [said for red, said in _sizes_read(subject) if red]


def _base_read(subject: Subject) -> list[tuple[bool, str]]:
    """The budget against the base: `True` for a base that could not be read, the one red,
    and `False` for each value raised, entry added or glob narrowed, which is recommended.

    ⛔ A budget is a recommendation (§ 38), so growing it against the base refuses nothing;
    the run says what grew, so a reviewer reads it in the change.
    """
    if subject.budget is None:
        return []
    base = subject.base
    if base["unread"] is not None:
        return [(True, f"the base could not be read: {base['unread']}. ⛔ So what this "
                       "change does to the budget is unread, which is never read as it "
                       "changing nothing (§ 38).")]
    now = _block(subject.budget)
    then = base["budget"]
    found: list[str] = []
    if then is None:
        for path, unit in _entries(now):
            before = base["texts"].get(path)
            text = subject.read(path)
            if before is None or isinstance(text, Exception):
                found.append(f"the seed names {_named(path, unit)}, which is not at the "
                             f"base {base['name']}, so its size could be this change's.")
                continue
            if unit is None:
                same = split_front(before)[1] == split_front(text)[1]
            else:
                same = units(split_front(before)[1]).get(unit) == \
                    units(split_front(text)[1]).get(unit)
            if not same:
                found.append(f"the seed names {_named(path, unit)}, which this change edits, "
                             "so its size could be this change's.")
        return [(False, said) for said in found]

    def raised(key: str, was: Value, is_: Value) -> None:
        if isinstance(was, int) and (not isinstance(is_, int) or is_ > was):
            found.append(f"`{key}` is {is_!r} where the base {base['name']} states {was!r}.")

    def narrowed(key: str, was: list[str], is_: list[str]) -> None:
        for gone in [one for one in was if one not in is_]:
            found.append(f"`{key}` no longer carries {gone!r}, which the base {base['name']} "
                         "states: what it held is taken off the budget.")

    raised("documents.budget.chars_per_token", then.get("chars_per_token"),
           now.get("chars_per_token"))
    at_base = _entries(then)
    for key, entry in _entries(now).items():
        was = at_base.get(key)
        if was is None:
            found.append(f"the baseline adds {_named(*key)}, which the base {base['name']} "
                         "does not carry.")
            continue
        for size in ("lines", "tokens"):
            raised(f"documents.budget.baseline {_named(*key)} {size}", was.get(size),
                   entry.get(size))
    classes = {_text(held.get("name")): held for held in _blocks(now.get("classes"))}
    for held in _blocks(then.get("classes")):
        name = _text(held.get("name"))
        if name not in classes:
            found.append(f"the class {name!r} the base {base['name']} states is gone, which "
                         "takes its files off every target.")
            continue
        for size in ("lines", "tokens", "unit_lines", "unit_tokens"):
            raised(f"documents.budget.classes {name!r} {size}", held.get(size),
                   classes[name].get(size))
        narrowed(f"documents.budget.classes {name!r} files", _texts(held.get("files")),
                 _texts(classes[name].get("files")))
    if then.get("always_loaded") is not None:
        was_loaded, is_loaded = _block(then.get("always_loaded")), _block(now.get("always_loaded"))
        for size in ("tokens", "target"):
            raised(f"documents.budget.always_loaded.{size}", was_loaded.get(size),
                   is_loaded.get(size))
        narrowed("documents.budget.always_loaded.frontmatter",
                 _texts(was_loaded.get("frontmatter")), _texts(is_loaded.get("frontmatter")))
        narrowed("documents.budget.always_loaded.rules",
                 _texts(was_loaded.get("rules")), _texts(is_loaded.get("rules")))
        narrowed("documents.budget.always_loaded.commands",
                 [_text(entry.get("command")) for entry in _blocks(was_loaded.get("commands"))],
                 [_text(entry.get("command")) for entry in _blocks(is_loaded.get("commands"))])
    return [(False, said) for said in found]


def check_the_budgets_base_is_read(subject: Subject) -> list[str]:
    """The budget at the base read, so what a change does to it is never read as nothing
    (§ 38)."""
    return [said for red, said in _base_read(subject) if red]


def budget_recommendations(subject: Subject) -> list[str]:
    """Every size above its target or ceiling, every entry that can come off, and what the
    change grew against the base: printed, and never a problem (§ 38)."""
    return [said for red, said in _sizes_read(subject) + _base_read(subject) if not red]


def budget_report(subject: Subject) -> list[str]:
    """How far each baselined size is from its target, and each lower ceiling to write."""
    if subject.budget is None:
        return []
    try:
        measured = _budgeted(subject)
    except Unreadable:
        return []
    said: list[str] = []
    entries = _entries(subject.budget)
    for path, unit, size, target in measured:
        entry = entries.get((path, unit))
        if entry is None:
            continue
        ceiling = _sizes(entry, "lines", "tokens")
        line = (f"{_named(path, unit)}: {_shown(size)}, ceiling {_shown(ceiling)}, "
                f"target {_shown(target)}")
        lower = (min(size[0], ceiling[0] if ceiling[0] is not None else size[0]),
                 min(size[1], ceiling[1] if ceiling[1] is not None else size[1]))
        if lower != ceiling:
            line += f"; write the ceiling as {_shown(lower)}"
        said.append(line)
    loaded = _block(subject.budget).get("always_loaded")
    if loaded is not None:
        try:
            total, _parts = _loaded(subject)
        except Unreadable:
            return said
        per_token = _block(subject.budget).get("chars_per_token")
        tokens = total // per_token if isinstance(per_token, int) else total
        said.append(f"the always-loaded total: {tokens} tokens, ceiling "
                    f"{_block(loaded).get('tokens')}, target {_block(loaded).get('target')}")
        aimed = _block(loaded).get("target")
        # ⛔ Reported and never refused: a total above its target names what to move (§ 38).
        if isinstance(aimed, int) and tokens > aimed:
            said.extend(f"above the target: {line}" for line in _to_move(subject,
                                                                          tokens - aimed))
    return said


def footprint(subject: Subject) -> list[str]:
    """Each governed document's lines and characters, where no budget is stated."""
    found: list[str] = []
    for path in subject.set_now:
        text = subject.read(path)
        if not isinstance(text, Exception):
            found.append(f"{path}: {len(text.splitlines())} lines, {len(text)} characters")
    return found


# The functions on the budget's path, which carry no numeric literal and read
# no module-level name bound to one (§ 38). ⚠️ `headings` is the link check's
# as much as the budget's, and its numbers are line offsets rather than sizes,
# so it is named in `NOT_SIZES` rather than listed here; `UNIT_LEVELS` is the
# heading depth a unit is cut at, never a size.
BUDGET_FUNCTIONS = (
    "split_front", "size_of", "units", "_sizes", "_over", "_shown", "_named", "_in_order",
    "_entries", "_budgeted", "_on_a_match", "_imports", "_rule", "_rules", "_sections",
    "_to_move", "_loaded", "_sizes_read", "_base_read", "check_a_document_keeps_its_budget",
    "check_the_budgets_base_is_read", "budget_recommendations", "budget_report", "footprint",
    "read_budget",
    "read_budget_inputs", "hold_budget", "budget_only",
)
NOT_SIZES = frozenset({"UNIT_LEVELS", "UNIT_LEVELS_TOP", "headings"})


def read_budget(subject: Subject, root: str) -> None:
    """What the budget reads beyond the governed set: its files, its commands, its base."""
    read_budget_inputs(subject, root)
    try:
        name = merge_base(root, integration(root))
        then = (BUDGET_AT or rendered_budget_at)(root, name)
        named = {_text(entry.get("file"))
                 for entry in _blocks(_block(subject.budget).get("baseline"))}
        texts = {path: shown_at(root, name, path) for path in sorted(named)}
    except Unreadable as exc:
        subject.base = {"name": "", "budget": None, "texts": {}, "unread": str(exc)}
        return
    subject.base = {"name": name, "budget": then, "texts": texts, "unread": None}


def read_budget_inputs(subject: Subject, root: str) -> None:
    """The files the budget's globs match and what its commands print, without the base."""
    budget = _block(subject.budget)
    globs = [glob for held in _blocks(budget.get("classes")) for glob in _texts(held.get("files"))]
    loaded = _block(budget.get("always_loaded"))
    globs += _texts(loaded.get("frontmatter")) + _texts(loaded.get("rules"))
    named = {_text(entry.get("file")) for entry in _blocks(budget.get("baseline"))}
    for path in subject.tracked:
        if path in subject.text or not (governed(path, globs) or path in named):
            continue
        try:
            with open(os.path.join(root, path), encoding="utf-8") as handle:
                subject.text[path] = handle.read()
        except (OSError, UnicodeDecodeError) as exc:
            subject.text[path] = exc
    for entry in _blocks(loaded.get("commands")):
        command = _text(entry.get("command"))
        try:
            ran = subprocess.run(shlex.split(command), cwd=root, input=_text(entry.get("input")),
                                 capture_output=True, text=True, check=False)
        except (OSError, ValueError) as exc:
            subject.printed[command] = exc
            continue
        subject.printed[command] = (
            ran.stdout if ran.returncode == 0
            else Unreadable(f"it exited {ran.returncode}: {ran.stderr.strip()}")
        )


CHECKS: list[tuple[str, str, Callable[[Subject], list[str]]]] = [
    ("every governed document has a row", COMPUTED,
     check_every_governed_document_has_a_row),
    ("a document names only what its row allows", COMPUTED,
     check_a_document_names_only_what_its_row_allows),
    ("a row names only edges the text carries", COMPUTED,
     check_a_row_names_only_edges_the_text_carries),
    ("every document is reachable from an entry point", COMPUTED,
     check_every_document_is_reachable),
    ("every link resolves", COMPUTED, check_every_link_resolves),
    ("no forbidden name appears", FORBIDDING, check_no_forbidden_name_appears),
    ("a table keeps its shape", COMPUTED, check_a_table_keeps_its_shape),
    ("a table row keeps its table", COMPUTED, check_a_table_row_keeps_its_table),
    ("no document leaves a fence open", COMPUTED, check_no_document_leaves_a_fence_open),
    ("a box diagram keeps its edges", COMPUTED, check_a_box_diagram_keeps_its_edges),
    ("a quoted sentence is still in its document", QUOTING,
     check_a_quoted_sentence_is_still_in_its_document),
    ("a document keeps its budget", COMPUTED, check_a_document_keeps_its_budget),
    ("the budget's base is read", COMPUTED, check_the_budgets_base_is_read),
]


def run(subject: Subject) -> dict[str, list[str]]:
    return {name: check(subject) for name, _kind, check in CHECKS}


def warnings(subject: Subject) -> list[str]:
    """What the quoting kind obliges, said on every run rather than at the load.

    ⛔ **Both failure modes, in both directions**, because the one that matters is
    invisible: a project told only that quoting is fragile hears *this may go red
    on a reword* and not *this stays green when the claim is reversed*.
    """
    said: list[str] = []
    # ⛔ The rows this project declines to enforce, counted on every run. Where
    # that is all of them, the three graph checks hold nothing and this is the
    # only place that says so -- a project reading their green as its documents
    # agreeing is the one misread the third state invites.
    unenforced = subject.unenforced
    if unenforced and not subject.enforced:
        said.append(
            f"every one of the {len(unenforced)} governed document(s) states "
            "`may_name: null`, so no edge is enforced: the two edge checks and the "
            "reachability check HOLD NOTHING and their green says nothing about whether "
            "these documents agree. ⛔ What is still held is the governed set, every "
            "link's target, the forbidden names and each document's own blocks."
        )
    elif unenforced:
        said.append(
            f"{len(unenforced)} of {len(subject.set_now)} governed document(s) state "
            "`may_name: null`, so the enforced edge is not held for them: "
            + ", ".join(sorted(unenforced)[:6])
            + (f" and {len(unenforced) - 6} more" if len(unenforced) > 6 else "")
            + ". ⚠️ `null` is not `[]` -- these documents may name anything."
        )
    if not subject.quoted:
        return said
    return said + [
        f"documents.quoted[{index}] quotes {str(entry.get('sentence'))[:50]!r} at "
        f"{entry.get('document')!r}. ⛔ This is the kind that does not work (§ 38): it "
        "goes RED on an innocent reword of a claim that is still true, and it stays "
        "GREEN when the sentence is reworded into its opposite. Its green says nothing "
        "about the claim. Derive the property instead, or forbid a stable name."
        for index, entry in enumerate(subject.quoted)
    ]


# --- copies: a run of words two governed documents share ----------------------
#
# ⛔ A report and never a check: it is not in `CHECKS`, it sets no exit status,
# and nothing a copy turns out to be can turn a run red. The run length is the
# project's (`documents.copied_words`) and no default is written here: absent,
# the report does not run, and the run says so.


class Copy(TypedDict):
    """One run of words two governed documents carry verbatim."""

    first: str
    first_line: int
    second: str
    second_line: int
    words: int
    text: str


def prose_words(text: str) -> list[tuple[int, str, int]]:
    """Every word of a document's prose, as (segment, word, line).

    ⛔ **A fenced line, a fence delimiter and a heading are not prose, and each
    one ends a segment**, so a run can neither include one nor span one: a
    command shown in two documents is an example rather than a copied rule, and
    a heading repeated where it is cited is how a citation reads. A word is what
    whitespace separates, compared exactly: the report is of verbatim copies.
    """
    inside, _open = fences(text)
    lines = text.splitlines()
    # ⛔ Frontmatter is the file's metadata, never its prose.
    skipped: set[int] = set()
    if lines and lines[0].strip() == "---":
        for number, line in enumerate(lines[1:], 2):
            if line.strip() in ("---", "..."):
                skipped.update(range(1, number + 1))
                break
    found: list[tuple[int, str, int]] = []
    segment = 0
    paragraph: list[tuple[int, str]] = []

    def flush(heading: bool) -> None:
        if not heading:
            found.extend(
                (segment, word, number) for number, line in paragraph for word in line.split()
            )
        paragraph.clear()

    for number, line in enumerate(lines, 1):
        if number in skipped or number in inside or FENCE.match(line) or HEADING.match(line):
            flush(False)
            segment += 1
        elif UNDERLINE.match(line):
            # ⚠️ A setext underline makes the **whole paragraph** above it a
            # heading, however many lines it wraps over; under a list item, a
            # table row or a quote the same line is a thematic break instead.
            flush(bool(paragraph) and not NOT_A_PARAGRAPH.match(paragraph[0][1]))
            segment += 1
        elif line.strip():
            paragraph.append((number, line))
        else:
            flush(False)
    flush(False)
    return found


def copies(subject: Subject) -> list[Copy]:
    """Every maximal run of at least `copied_words` words two governed documents share.

    Each window of that many words is keyed exactly. For each pair of documents,
    the first one's windows the second also carries are walked in order, and
    each is extended forward against the **first** place the second document
    carries it, while the next word agrees, so one copy is one run however many
    windows it spans. The words a run covers are not matched again.

    ⚠️ Matched against one place and never against every pair of places: a
    window repeated through two documents would otherwise be paired every way,
    and the measured cost grew fourfold with each doubling of the repetition.
    A run is reported once per pair, in the order the first document carries
    it. ⛔ A run whose words lie inside a sentence a `quoted` entry declares is
    left out: that copy is one the project already stated.
    """
    size = subject.copied_words
    if size is None:
        return []
    streams: dict[str, list[tuple[int, str, int]]] = {}
    for path in sorted(subject.set_now):
        text = subject.read(path)
        if not isinstance(text, Exception):
            streams[path] = prose_words(text)
    # Each window, to the places each document carries it, in order.
    where: dict[tuple[str, ...], dict[str, list[int]]] = {}
    for path, stream in streams.items():
        for start in range(len(stream) - size + 1):
            if stream[start][0] != stream[start + size - 1][0]:
                continue
            key = tuple(word for _segment, word, _line in stream[start:start + size])
            where.setdefault(key, {}).setdefault(path, []).append(start)
    starts: dict[tuple[str, str], set[int]] = {}
    for places in where.values():
        holders = sorted(places)
        for index, first in enumerate(holders):
            for second in holders[index + 1:]:
                starts.setdefault((first, second), set()).update(places[first])
    # Padded with a space each side, so a run lies inside a sentence word for
    # word: a sentence carrying the run's first word as the end of a longer one
    # does not exempt it.
    quoted = [f" {flat(_text(entry.get('sentence')))} " for entry in subject.quoted]
    found: list[Copy] = []
    for (first, second), positions in sorted(starts.items()):
        one, other = streams[first], streams[second]
        covered = -1
        for at in sorted(positions):
            if at <= covered:
                continue
            key = tuple(word for _segment, word, _line in one[at:at + size])
            there = where[key][second][0]
            length = size
            while (
                at + length < len(one) and there + length < len(other)
                and one[at + length][0] == one[at][0]
                and other[there + length][0] == other[there][0]
                and one[at + length][1] == other[there + length][1]
            ):
                length += 1
            covered = at + length - 1
            text = " ".join(word for _segment, word, _line in one[at:at + length])
            if any(f" {text} " in sentence for sentence in quoted):
                continue
            found.append({
                "first": first, "first_line": one[at][2],
                "second": second, "second_line": other[there][2],
                "words": length, "text": text,
            })
    return found


def copy_report(subject: Subject) -> list[str]:
    """The copies, grouped by pair of documents, the pair carrying most words first."""
    if subject.copied_words is None:
        return [
            "copies: off -- `documents.copied_words` is not stated, so no run of words "
            "two documents share is looked for. ⛔ Not a statement that nothing is copied."
        ]
    found = copies(subject)
    pairs: dict[tuple[str, str], list[Copy]] = {}
    for copy in found:
        pairs.setdefault((copy["first"], copy["second"]), []).append(copy)
    lines = [
        f"copies: {len(found)} run(s) of {subject.copied_words} or more words carried "
        f"verbatim by two governed documents, over {len(pairs)} pair(s). ⚠️ Reported and "
        "never held: a copy may be a stock phrase or a citation's own wording, and only a "
        "reader can tell a rule copied away from where it is stated."
    ]
    def most_words_first(
        item: tuple[tuple[str, str], list[Copy]],
    ) -> tuple[int, tuple[str, str]]:
        return (-sum(copy["words"] for copy in item[1]), item[0])

    def longest_first(copy: Copy) -> tuple[int, int, int]:
        return (-copy["words"], copy["first_line"], copy["second_line"])

    for (first, second), runs in sorted(pairs.items(), key=most_words_first):
        lines.append(
            f"  {first} <-> {second}: {len(runs)} run(s), "
            f"{sum(c['words'] for c in runs)} words"
        )
        for copy in sorted(runs, key=longest_first):
            lines.append(
                f"    {copy['words']:>4} words  {first}:{copy['first_line']}  "
                f"{second}:{copy['second_line']}  {copy['text'][:70]!r}"
            )
    return lines


def hold(subject: Subject) -> int:
    """Run every check over one subject, print the verdict, and return the status.

    ⛔ One function for both callers -- the toolkit's own `main` below the
    sentinel and the vendored copy's `vendored_main` above it -- so the two
    cannot print different verdicts over the same tree.
    """
    results = run(subject)
    for name, kind, _check in CHECKS:
        found = results[name]
        print(f"  {'FAIL' if found else 'ok  '}  [{kind:<10}] {name}")
    said = warnings(subject)
    if said:
        print()
        for warning in said:
            print(f"  warn  {warning}")
    # ⛔ The footprint where no budget is stated, and the distance to each target
    # where one is: a report, and never a verdict of its own (§ 38).
    if subject.budget is None:
        print("\n  size  no budget is stated (`documents.budget`), so no size is refused. "
              "The footprint:")
        for line in footprint(subject):
            print(f"          {line}")
    else:
        print(f"\n  size  read against the base {subject.base['name'] or '(unread)'}:")
        for line in budget_report(subject):
            print(f"          {line}")
        recommended = budget_recommendations(subject)
        if recommended:
            print("\n  size  recommended, and never refused: a size is not worth an "
                  "instruction (§ 38):")
            for line in recommended:
                print(f"  warn  {line}")
        # A budget stating no class holds no document to a size, so their footprint is
        # printed as with no budget (§ 38).
        if "classes" not in _block(subject.budget):
            print("\n  size  the budget states no class, so no document's size is refused. "
                  "The footprint:")
            for line in footprint(subject):
                print(f"          {line}")
    # ⛔ Before the verdict and outside it: the copies are printed on the red
    # path and the green one alike, and nothing here reads them to decide the
    # status, which comes from `results` alone. The verdict is printed last, so
    # a long report never pushes it out of the end of the log.
    print()
    for line in copy_report(subject):
        print(f"  {line}")
    problems = [problem for found in results.values() for problem in found]
    if problems:
        print(f"\n{len(problems)} problem(s):\n")
        for problem in problems:
            print(f"  - {problem}")
        print(
            "\n⚠️ When one of these goes red, the assertion is as likely to be wrong as "
            "the document (§ 38). Read the row and the text against each other before "
            "editing either."
        )
        return 1
    # ⛔ The summary names what was **held** and nothing more. ⚠️ Measured on
    # this file's own first form: it said every document names what its row
    # allows and is reached from an entry point, which is false of a project
    # whose rows state `may_name: null` -- the three graph checks held nothing
    # there, and the sentence asserted they had passed.
    held = [
        f"all {len(subject.set_now)} governed document(s) have a row",
        "every relative link reaches a file and a heading the index holds"
        + (f" or {len(subject.exempt)} exempt glob(s) cover" if subject.exempt else ""),
        "no forbidden name appears",
        ("no size is refused, and every size above a target is printed as recommended"
         if subject.budget is not None else "no size is held"),
        "and every one keeps its own blocks"
        + (
            ", its box diagrams' edges included" if subject.diagrams_held
            else " -- no box diagram is held, `documents.box_diagrams` "
            + ("stating `held: false`" if subject.box_diagrams else "being unstated")
        ),
    ]
    if subject.enforced:
        held.insert(1, (
            f"{len(subject.enforced)} of them name only what their row allows and all "
            "of it, and are reached from an entry point"
        ))
    print("\n" + "; ".join(held) + ".")
    return 0


# The checks a project governing no document still runs where it states a budget (§ 38).
BUDGET_CHECKS = ("a document keeps its budget", "the budget's base is read")


def budget_only(facet: Block) -> bool:
    """Whether a facet governs no document and still states a budget, held alone (§ 38)."""
    return facet.get("carrier") != LIST and facet.get("budget") is not None


def hold_budget(subject: Subject) -> int:
    """The budget's checks alone, for a project whose `documents.carrier` is `none` (§ 38).

    ⛔ The same functions `hold` runs, over a subject with no governed document, so the
    always-loaded total reads the same under either carrier.
    """
    problems: list[str] = []
    for name, kind, check in CHECKS:
        if name not in BUDGET_CHECKS:
            continue
        found = check(subject)
        print(f"  {'FAIL' if found else 'ok  '}  [{kind:<10}] {name}")
        problems.extend(found)
    print(f"\n  size  read against the base {subject.base['name'] or '(unread)'}:")
    for line in budget_report(subject):
        print(f"          {line}")
    for line in budget_recommendations(subject):
        print(f"  warn  {line}")
    if problems:
        print(f"\n{len(problems)} problem(s):\n")
        for problem in problems:
            print(f"  - {problem}")
        return 1
    print("\nno document is governed (`documents.carrier: none`); the always-loaded total "
          "was read, and a size above its ceiling is recommended, never refused.")
    return 0


def vendored_main(argv: list[str]) -> int:
    """The rendered copy's entry point: the facet rendered in, the checkout read.

    ⛔ **It reads no configuration and imports nothing of the toolkit's**, which
    is the whole of what makes it runnable on a host: the checkout holds this
    file and the documents, and nothing else is assumed to be there.
    """
    parser = argparse.ArgumentParser(
        description="Hold this repository's documents to the facet rendered into this copy.",
    )
    # ⛔ Strict: an argument this copy does not take is refused rather than
    # ignored, so a flag meant for the toolkit's copy is never read as a run.
    parser.parse_args(argv)
    if not STATED:
        # ⛔ Not a verdict, and not green: a copy holding no facet holds nothing,
        # which the install step never writes -- so meeting one is a copy taken
        # by hand, and saying so is the answer.
        print(
            "This copy holds no facet, so there is nothing to hold a document to. The "
            "facet is the project's own and is rendered in by the install step.",
            file=sys.stderr,
        )
        return 2
    repository = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    root = os.path.normpath(os.path.join(repository, _text(STATED["root"])))
    facet = _block(STATED["facet"])
    if budget_only(facet):
        return hold_budget(read_subject(root, facet))
    return hold(read_subject(root, facet))


if __name__ == "__main__":
    sys.exit(vendored_main(sys.argv[1:]))
