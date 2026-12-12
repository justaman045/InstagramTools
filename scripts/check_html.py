#!/usr/bin/env python3
"""
Validate that the extension's HTML files are well-formed.

Uses the stdlib HTML parser and a tag stack, so nested elements are handled
correctly (the previous inline regex checker reported valid documents as
"unclosed" because it ignored nesting order and void elements).

Exit code 0 = OK, 1 = errors found.
"""

import sys
from html.parser import HTMLParser

VOID_ELEMENTS = {
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta",
    "param", "source", "track", "wbr",
}

# Elements whose end tag is optional in HTML; we still accept them explicitly.
OPTIONAL_END = {"li", "p", "option", "tr", "td", "th", "thead", "tbody", "dt", "dd"}


class Checker(HTMLParser):
    def __init__(self, path):
        super().__init__(convert_charrefs=True)
        self.path = path
        self.stack = []
        self.errors = []

    def handle_starttag(self, tag, attrs):
        if tag in VOID_ELEMENTS:
            return
        self.stack.append((tag, self.getpos()[0]))

    def handle_startendtag(self, tag, attrs):
        return  # self-closing, nothing to track

    def handle_endtag(self, tag):
        if tag in VOID_ELEMENTS:
            return
        if not self.stack:
            self.errors.append(f"{self.path}:{self.getpos()[0]}: closing </{tag}> with no open tag")
            return
        open_tag, open_line = self.stack[-1]
        if open_tag == tag:
            self.stack.pop()
            return
        # look for the tag further down the stack
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i][0] == tag:
                unclosed = [t for t, _ in self.stack[i + 1:]]
                self.errors.append(
                    f"{self.path}:{self.getpos()[0]}: </{tag}> closes while "
                    f"{', '.join('<%s>' % u for u in unclosed)} is still open"
                )
                del self.stack[i:]
                return
        self.errors.append(f"{self.path}:{self.getpos()[0]}: unexpected closing </{tag}>")

    def error(self, message):
        self.errors.append(f"{self.path}: {message}")


def check(path):
    checker = Checker(path)
    with open(path, encoding="utf-8") as fh:
        checker.feed(fh.read())
        checker.close()
    for tag, line in checker.stack:
        checker.errors.append(f"{path}:{line}: <{tag}> is never closed")
    return checker.errors


def main(paths):
    errors = []
    for path in paths:
        errors.extend(check(path))
    if errors:
        for err in errors:
            print("ERROR:", err)
        return 1
    print("HTML structure OK:", ", ".join(paths))
    return 0


if __name__ == "__main__":
    files = sys.argv[1:] or ["src/popup.html"]
    sys.exit(main(files))
