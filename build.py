"""Bundle each widget in src/ into a bookmarklet and build the site into _site/.

Usage: uv run build.py

Every src/*.js except the shared modules is a widget entry point and needs a
`// bookmarklet: <name>` line, which becomes the bookmark's label, an
`// about: <text>` line, shown under it, and `// added: YYYY-MM-DD` and
`// updated: YYYY-MM-DD` lines, shown on its card and page. The install page lists
the newest first, so a new widget never moves the ones people know. esbuild (via
npx) inlines the shell into each one, so every bookmarklet is self-contained: Gmail's CSP blocks loading scripts from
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
from datetime import date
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
ADDED_PATTERN = re.compile(r"^// added: (.+)$", re.MULTILINE)
UPDATED_PATTERN = re.compile(r"^// updated: (.+)$", re.MULTILINE)
LEADING_EMOJI = re.compile(r"^\W+")
SOURCE_URL = "https://github.com/PythonicVarun/bookmarklet-widgets-poc/blob/main/src"
MARKERS = re.compile(
    r"(<!-- bookmarklets:start -->).*?(<!-- bookmarklets:end -->)", re.DOTALL
)


@dataclass(frozen=True)
class Widget:
    slug: str
    title: str
    about: str
    added: date
    updated: date
    href: str

    @property
    def name(self) -> str:
        return LEADING_EMOJI.sub("", self.title)

    @property
    def source_url(self) -> str:
        return f"{SOURCE_URL}/{self.slug}.js"

    @property
    def dates(self) -> str:
        return f"Added {format_date(self.added)} · Updated {format_date(self.updated)}"


def read_header(source: Path, pattern: re.Pattern[str], label: str) -> str:
    match = pattern.search(source.read_text(encoding="utf-8"))
    if not match:
        raise ValueError(f"{source.name} has no '// {label}: <text>' line")
    return match.group(1).strip()


def read_date(source: Path, pattern: re.Pattern[str], label: str) -> date:
    text = read_header(source, pattern, label)
    try:
        return date.fromisoformat(text)
    except ValueError as exc:
        raise ValueError(
            f"{source.name}: '// {label}: {text}' is not a YYYY-MM-DD date"
        ) from exc


def read_added(source: Path) -> date:
    return read_date(source, ADDED_PATTERN, "added")


def read_updated(source: Path, added: date) -> date:
    updated = read_date(source, UPDATED_PATTERN, "updated")
    if updated < added:
        raise ValueError(f"{source.name}: updated {updated} is before added {added}")
    return updated


def format_date(day: date) -> str:
    return f"{day.day} {day:%b %Y}"


def widget_sources() -> list[Path]:
    sources = [path for path in SRC.glob("*.js") if path.name not in SHARED_MODULES]
    by_name = sorted(sources, key=lambda path: path.name)
    # Stable sort, so widgets added on the same day stay in name order.
    return sorted(by_name, key=read_added, reverse=True)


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
    added = read_added(source)
    return Widget(
        slug=source.stem,
        title=read_header(source, TITLE_PATTERN, "bookmarklet"),
        about=read_header(source, ABOUT_PATTERN, "about"),
        added=added,
        updated=read_updated(source, added),
        href=to_bookmarklet(bundle(source)),
    )


def render_card(widget: Widget) -> str:
    return (
        '      <li class="card">'
        f'<a class="bookmarklet" href="{html.escape(widget.href)}">{html.escape(widget.title)}</a>'
        f"<p>{html.escape(widget.about)}</p>"
        f'<p class="dates">{html.escape(widget.dates)}</p>'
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
        dates=html.escape(widget.dates),
        source=html.escape(widget.source_url),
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
