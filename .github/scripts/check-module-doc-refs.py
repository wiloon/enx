"""Check a module doc's references against the repository (ADR-142).

Usage: python3 .github/scripts/check-module-doc-refs.py <doc>   (or task docs:check-refs DOC=<doc>)

Checks that every backticked repo-relative path exists, every relative link
resolves, every symbol or test cited with its file is in that file, and every
test cited by name and line is at that line. Prints one line per reference
("ok" or "MISSING") and a summary; exits 1 when any reference is missing.
Tested by .github/scripts/__tests__/check-module-doc-refs.test.sh.
"""
import os
import re
import subprocess
import sys

# A backticked repository path: has a slash, is not a route or a placeholder.
PATH_RE = re.compile(r'`([^`\s<>*]+/[^`\s<>*]+)`')
# A Markdown link target, without its #fragment.
LINK_RE = re.compile(r'\]\(([^)#\s]*)(?:#[^)\s]*)?\)')

# A run of backticked names: `A`, `B` and `C`
NAMES = r'((?:`[^`\n/]+`(?:, | and )?)+)'
# "`A`, `B` in `p1`" or "... in `p1` and `p2`" (the name is in one of them)
IN_FILE_RE = re.compile(NAMES + r' in `([^`\s]+/[^`\s]+)`(?: and `([^`\s]+/[^`\s]+)`)?')

# "in `p`: `A`, `B`" (a code-map row)
FILE_COLON_RE = re.compile(r'in `([^`\s]+/[^`\s]+)`: ' + NAMES)

# "`p` (`A`, `B`)" (a file followed by the names it holds)
FILE_PAREN_RE = re.compile(r'`([^`\s]+/[^`\s]+\.\w+)` \(' + NAMES + r'\)')

# "`A` (`p`" (a name followed by its file; more may follow inside the parentheses)
NAME_PAREN_RE = re.compile(r'`([^`\n/ ]+)` \(`([^`\s]+/[^`\s]+\.\w+)`')

# "`p` (... "test name", line N ...)": a test cited by name and line
FILE_NOTE_RE = re.compile(r'`([^`\s]+/[^`\s]+\.\w+)` \(([^)]*)\)')
TEST_AT_LINE_RE = re.compile(r'"([^"]+)", line (\d+)')


def cited_tests(text):
    """Yield (test name, file, line) for every test cited by name and line."""
    for m in FILE_NOTE_RE.finditer(text):
        for name, line in TEST_AT_LINE_RE.findall(m.group(2)):
            yield name, m.group(1), int(line)


def cited_symbols(text):
    """Yield (name, files) for every name cited together with its file(s)."""
    for m in IN_FILE_RE.finditer(text):
        files = tuple(p for p in m.group(2, 3) if p)
        for name in re.findall(r'`([^`]+)`', m.group(1)):
            yield name, files
    for m in FILE_PAREN_RE.finditer(text):
        for name in re.findall(r'`([^`]+)`', m.group(2)):
            yield name, (m.group(1),)
    for m in NAME_PAREN_RE.finditer(text):
        yield m.group(1), (m.group(2),)
    for m in FILE_COLON_RE.finditer(text):
        for name in re.findall(r'`([^`]+)`', m.group(2)):
            yield name, (m.group(1),)


def identifier(name):
    """The identifier to look for: `Type.Method(args)` -> `Method`; None for a non-identifier."""
    ident = re.sub(r'\(.*', '', name).split('.')[-1]
    return ident if re.fullmatch(r'[A-Za-z_]\w*', ident) else None


def defined_in(ident, path, files):
    if path not in files:
        return False
    with open(path, encoding='utf-8') as f:
        return re.search(r'\b' + re.escape(ident) + r'\b', f.read()) is not None


def tracked_files():
    out = subprocess.check_output(['git', 'ls-files', '--cached', '--others', '--exclude-standard'], text=True)
    return set(out.splitlines())


def looks_like_path(token):
    return not token.startswith('/') and re.search(r'\.\w+$', token.rsplit('/', 1)[-1])


def main(doc):
    doc = os.path.abspath(doc)
    os.chdir(subprocess.check_output(['git', 'rev-parse', '--show-toplevel'], text=True).strip())
    text = open(doc, encoding='utf-8').read()
    files = tracked_files()
    results = []

    def report(ok, what):
        print(f'{"ok     " if ok else "MISSING"} {what}')
        results.append(ok)

    for path in sorted(set(PATH_RE.findall(text))):
        if os.path.isdir(path) or looks_like_path(path):
            report(path in files or os.path.isdir(path), f'path {path}')

    docdir = os.path.dirname(doc)
    for link in sorted(set(LINK_RE.findall(text))):
        if not link or re.match(r'[a-z]+:', link):
            continue  # same-page anchor, or an external URL
        report(os.path.exists(os.path.normpath(os.path.join(docdir, link))), f'link {link}')

    for name, paths in sorted(set(cited_symbols(text))):
        ident = identifier(name)
        if ident is None:
            continue  # a value such as `Origin === 'ai'`, not a symbol
        report(any(defined_in(ident, p, files) for p in paths), f'symbol {name} in {" and ".join(paths)}')

    for name, path, line in sorted(set(cited_tests(text))):
        lines = open(path, encoding='utf-8').read().split('\n') if path in files else []
        report(line <= len(lines) and name in lines[line - 1], f'test "{name}" at {path}:{line}')

    missing = results.count(False)
    print(f'{len(results)} references checked, {missing} missing')
    return 1 if missing else 0


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__.strip())
    sys.exit(main(sys.argv[1]))
