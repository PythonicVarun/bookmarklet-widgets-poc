"""Minify the built site in place and make sure the bookmarklets survive it.

Usage: uv run --no-project --with tdewolff-minify==<version> python .github/scripts/minify_site.py _site

The bookmarklet links are already minified and URL-encoded by build.py. If the HTML minifier
ever rewrites one, the bookmark breaks silently, so the build fails instead.
"""

import html
import re
import sys
from pathlib import Path

import minify

MEDIA_TYPES = {
    ".html": "text/html",
    ".svg": "image/svg+xml",
    ".css": "text/css",
    ".js": "application/javascript",
}
BOOKMARKLET_HREF = re.compile(r"""href=["']?(javascript:[^"'\s>]+)""")


def bookmarklets(page: str) -> list[str]:
    return [html.unescape(href) for href in BOOKMARKLET_HREF.findall(page)]


def minify_file(path: Path) -> None:
    source = path.read_text(encoding="utf-8")
    result = minify.string(MEDIA_TYPES[path.suffix], source)
    if bookmarklets(result) != bookmarklets(source):
        raise RuntimeError(f"minifying {path} changed a bookmarklet link")
    path.write_text(result, encoding="utf-8")
    print(f"{path}: {len(source)} -> {len(result)} bytes", file=sys.stderr)


def main(site: Path) -> int:
    files = sorted(path for path in site.rglob("*") if path.suffix in MEDIA_TYPES)
    if not files:
        raise RuntimeError(f"nothing to minify in {site}")
    for path in files:
        minify_file(path)
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("usage: minify_site.py <site-dir>", file=sys.stderr)
        sys.exit(2)
    try:
        sys.exit(main(Path(sys.argv[1])))
    except RuntimeError as error:
        print(f"error: {error}", file=sys.stderr)
        sys.exit(1)
