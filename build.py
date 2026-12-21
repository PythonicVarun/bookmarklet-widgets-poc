"""Bundle each widget in src/ into a bookmarklet and write the links into index.html.

Usage: uv run build.py

Every src/*.js except the shared modules is a widget entry point and needs a
`// bookmarklet: <name>` line, which becomes the bookmark's label, and an
`// about: <text>` line, shown under it on the install page. esbuild (via npx)
inlines the shell into each one, so every bookmarklet is self-contained: Gmail's CSP
blocks loading scripts from anywhere else.
"""

import html
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).parent
SRC = ROOT / "src"
INDEX = ROOT / "index.html"
SHARED_MODULES = {"widget-shell.js", "chat-status.js"}
ESBUILD = ["npx", "--yes", "esbuild@0.25.0"]
ESBUILD_FLAGS = [
    "--bundle",
    "--format=iife",
    "--minify",
    "--target=chrome116",
    "--charset=utf8",
    "--log-level=warning",
]
TITLE_PATTERN = re.compile(r"^// bookmarklet: (.+)$", re.MULTILINE)
ABOUT_PATTERN = re.compile(r"^// about: (.+)$", re.MULTILINE)
MARKERS = re.compile(
    r"(<!-- bookmarklets:start -->).*?(<!-- bookmarklets:end -->)", re.DOTALL
)


# Shown first on the install page, in this order; any other widget follows alphabetically.
FEATURED = ("gmail.js", "nse.js", "gemini.js")


def widget_sources() -> list[Path]:
    sources = [path for path in SRC.glob("*.js") if path.name not in SHARED_MODULES]
    return sorted(
        sources,
        key=lambda path: (
            FEATURED.index(path.name) if path.name in FEATURED else len(FEATURED),
            path.name,
        ),
    )


def read_header(source: Path, pattern: re.Pattern[str], label: str) -> str:
    match = pattern.search(source.read_text(encoding="utf-8"))
    if not match:
        raise ValueError(f"{source.name} has no '// {label}: <text>' line")
    return match.group(1).strip()


def bundle(source: Path) -> str:
    result = subprocess.run(
        [*ESBUILD, str(source), *ESBUILD_FLAGS],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError(f"esbuild failed for {source.name}:\n{result.stderr}")
    return result.stdout.strip()


def to_bookmarklet(code: str) -> str:
    return f"javascript:{quote(code, safe='')}"


def render_card(title: str, about: str, href: str) -> str:
    return (
        '      <li class="card">'
        f'<a class="bookmarklet" href="{html.escape(href)}">{html.escape(title)}</a>'
        f"<p>{html.escape(about)}</p></li>"
    )


def inject_links(page: str, links: str) -> str:
    if not MARKERS.search(page):
        raise ValueError(f"{INDEX.name} is missing the bookmarklets:start/end markers")
    return MARKERS.sub(
        lambda match: f"{match.group(1)}\n{links}\n      {match.group(2)}",
        page,
        count=1,
    )


def main() -> int:
    links: list[str] = []
    for source in widget_sources():
        title = read_header(source, TITLE_PATTERN, "bookmarklet")
        about = read_header(source, ABOUT_PATTERN, "about")
        href = to_bookmarklet(bundle(source))
        links.append(render_card(title, about, href))
        print(f"{source.name}: {title} ({len(href) / 1024:.1f} KiB)", file=sys.stderr)
    INDEX.write_text(
        inject_links(INDEX.read_text(encoding="utf-8"), "\n".join(links)),
        encoding="utf-8",
    )
    print(f"wrote {len(links)} bookmarklet(s) into {INDEX.name}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, RuntimeError) as error:
        print(f"error: {error}", file=sys.stderr)
        sys.exit(1)
