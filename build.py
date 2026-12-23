"""Bundle each widget in src/ into a bookmarklet and build the site into _site/.

Usage: uv run build.py

Every src/*.js except the shared modules is a widget entry point and needs a
`// bookmarklet: <name>` line, which becomes the bookmark's label, and an
`// about: <text>` line, shown under it. esbuild (via npx) inlines the shell into each
one, so every bookmarklet is self-contained: Gmail's CSP blocks loading scripts from
anywhere else.

index.html lists every widget. Each widget also gets its own page at _site/<name>/,
built from pages/_template.html and the details in pages/<name>.html.
"""

import html
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from string import Template
from urllib.parse import quote

ROOT = Path(__file__).parent
SRC = ROOT / "src"
PAGES = ROOT / "pages"
SITE = ROOT / "_site"
INDEX = ROOT / "index.html"
WIDGET_TEMPLATE = PAGES / "_template.html"
ASSETS = ("favicon.svg", "style.css", "theme.js")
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
LEADING_EMOJI = re.compile(r"^\W+")
MARKERS = re.compile(
    r"(<!-- bookmarklets:start -->).*?(<!-- bookmarklets:end -->)", re.DOTALL
)


# Shown first on the install page, in this order; any other widget follows alphabetically.
FEATURED = ("gmail.js", "nse.js", "gemini.js")


@dataclass(frozen=True)
class Widget:
    slug: str
    title: str
    about: str
    href: str

    @property
    def name(self) -> str:
        return LEADING_EMOJI.sub("", self.title)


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


def build_widget(source: Path) -> Widget:
    return Widget(
        slug=source.stem,
        title=read_header(source, TITLE_PATTERN, "bookmarklet"),
        about=read_header(source, ABOUT_PATTERN, "about"),
        href=to_bookmarklet(bundle(source)),
    )


def render_card(widget: Widget) -> str:
    return (
        '      <li class="card">'
        f'<a class="bookmarklet" href="{html.escape(widget.href)}">{html.escape(widget.title)}</a>'
        f"<p>{html.escape(widget.about)}</p>"
        f'<a class="more" href="{widget.slug}/">Details →</a></li>'
    )


def inject_links(page: str, links: str) -> str:
    if not MARKERS.search(page):
        raise ValueError(f"{INDEX.name} is missing the bookmarklets:start/end markers")
    return MARKERS.sub(
        lambda match: f"{match.group(1)}\n{links}\n      {match.group(2)}",
        page,
        count=1,
    )


def read_details(widget: Widget) -> str:
    path = PAGES / f"{widget.slug}.html"
    if not path.exists():
        raise ValueError(
            f"{widget.slug} has no details page at {path.relative_to(ROOT)}"
        )
    return path.read_text(encoding="utf-8")


def render_widget_page(template: Template, widget: Widget) -> str:
    return template.substitute(
        name=html.escape(widget.name),
        title=html.escape(widget.title),
        about=html.escape(widget.about),
        href=html.escape(widget.href),
        details=read_details(widget),
    )


def write_site(widgets: list[Widget]) -> None:
    shutil.rmtree(SITE, ignore_errors=True)
    SITE.mkdir()
    for asset in ASSETS:
        shutil.copy2(ROOT / asset, SITE / asset)
    links = "\n".join(render_card(widget) for widget in widgets)
    (SITE / "index.html").write_text(
        inject_links(INDEX.read_text(encoding="utf-8"), links), encoding="utf-8"
    )
    template = Template(WIDGET_TEMPLATE.read_text(encoding="utf-8"))
    for widget in widgets:
        page = SITE / widget.slug / "index.html"
        page.parent.mkdir()
        page.write_text(render_widget_page(template, widget), encoding="utf-8")


def main() -> int:
    widgets: list[Widget] = []
    for source in widget_sources():
        widget = build_widget(source)
        widgets.append(widget)
        print(
            f"{source.name}: {widget.title} ({len(widget.href) / 1024:.1f} KiB)",
            file=sys.stderr,
        )
    write_site(widgets)
    print(
        f"wrote {len(widgets)} widget(s) and their pages into {SITE.name}/",
        file=sys.stderr,
    )
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, RuntimeError, KeyError) as error:
        print(f"error: {error}", file=sys.stderr)
        sys.exit(1)
