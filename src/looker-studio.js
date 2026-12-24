// bookmarklet: 📋 Looker Studio tables
// about: On lookerstudio.google.com. Lists every table on the report page and saves each one as a CSV, scrolling and paging through it so you get every row, not just the ones on screen. Charts are skipped, and it tells you plainly when a page has only charts.
// added: 2026-12-24
// updated: 2026-12-24
import { createWidget } from "./widget-shell.js";

// Looker Studio (renamed Data Studio in Dec 2026, now also datastudio.google.com) draws tables
// as plain divs, not <table> or ARIA grids. Checked on a live report, 24 Dec 2026:
//   upgraded-table                       one table component
//     .headerRow .headerCell .colName      column headers (full name in title)
//     .tableBody                           body; scrolls, and only renders the rows in view
//       .leftPinnedColsContainer .row      pinned columns, when the table has any
//       .centerColsContainer .row .cell    the rest; value in .cell-value
//   .pageControl .pageLabel              "1 - 100 / 2,350"
//   .pageControl .pageForward/.pageBack  paging buttons, .disabled at either end
// Expect this to break if Looker Studio changes its table markup.

const TABLE_ROOT = "upgraded-table";
const HEADER_ROW = ".headerRow";
const HEADER_CELL = ".headerCell";
const BODY = ".tableBody";
const ROW = ".row";
const CELL = ".cell";
const PAGE_CONTROL = ".pageControl";
const PAGE_LABEL = ".pageLabel";
const PAGE_NEXT = ".pageForward";
const PAGE_BACK = ".pageBack";
const ICONS =
    "mat-icon, .material-icons, .material-icons-extended, [class*='material-symbols'], svg, style, script";

const CHANGE_THROTTLE_MS = 600;
const FRAME_POLL_MS = 2000;
const POLL_FALLBACK_MS = 10_000;
const QUIET_MS = 200;
const SCROLL_QUIET_MS = 80;
const STATIC_CHECK_MS = 800;
const SETTLE_MAX_MS = 3000;
const PAGE_TURN_TIMEOUT_MS = 20_000;
const MAX_SCROLL_STEPS = 50_000;
const MAX_PAGES = 5000;
const MAX_ROWS = 500_000;
const MIN_CHART_SIZE = { width: 60, height: 40 };

const styleOf = (el) => el.ownerDocument.defaultView.getComputedStyle(el);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const nextFrame = () =>
    new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );

const waitForQuiet = (root, maxMs = SETTLE_MAX_MS, quietMs = QUIET_MS) =>
    new Promise((resolve) => {
        let quietTimer = 0;
        const done = () => {
            observer.disconnect();
            clearTimeout(quietTimer);
            clearTimeout(capTimer);
            resolve();
        };
        const observer = new MutationObserver(() => {
            clearTimeout(quietTimer);
            quietTimer = setTimeout(done, quietMs);
        });
        observer.observe(root, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
        });
        quietTimer = setTimeout(done, quietMs);
        const capTimer = setTimeout(done, maxMs);
    });

const settle = async (root) => {
    await nextFrame();
    await waitForQuiet(root);
};

const waitUntil = async (test, timeoutMs, everyMs = 100) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (test()) return true;
        await sleep(everyMs);
    }
    return test();
};

const isVisible = (el) => {
    const box = el.getBoundingClientRect();
    if (box.width < 4 || box.height < 4) return false;
    return typeof el.checkVisibility === "function"
        ? el.checkVisibility({ visibilityProperty: true })
        : true;
};

// A custom element like <upgraded-table> can be display: inline or contents and report an empty
// box even though its content shows, so fall back to its first visible part.
const shownPart = (el) =>
    isVisible(el)
        ? el
        : ([...el.querySelectorAll(`${HEADER_ROW}, ${BODY}, :scope > *`)].find(
              isVisible,
          ) ?? null);

const cleanText = (text) =>
    text
        .replace(/\u00a0/g, " ")
        .split("\n")
        .map((line) => line.replace(/[ \t\r\f\v]+/g, " ").trim())
        .filter((line, i, lines) => line || (i > 0 && i < lines.length - 1))
        .join("\n")
        .replace(/\n{2,}/g, "\n")
        .trim();

// Drops icon ligatures ("arrow_drop_down") and SVG labels, keeps line breaks.
const visibleText = (el) => {
    let out = "";
    const walker = el.ownerDocument.createTreeWalker(
        el,
        NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
        {
            acceptNode: (node) =>
                node.nodeType === Node.ELEMENT_NODE &&
                node !== el &&
                node.matches(ICONS)
                    ? NodeFilter.FILTER_REJECT
                    : NodeFilter.FILTER_ACCEPT,
        },
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.nodeType === Node.TEXT_NODE) out += node.nodeValue;
        else if (node.tagName === "BR") out += "\n";
        else if (out && /^(DIV|P|LI|TR)$/.test(node.tagName)) out += "\n";
    }
    return cleanText(out);
};

const usefulTitle = (el) => {
    const title = el?.getAttribute("title")?.trim();
    return title && title !== "undefined" && title !== "null" ? title : "";
};

const cellValue = (cell) => {
    const inner = cell.querySelector(".cell-value") ?? cell;
    const text = visibleText(inner);
    if (text) return text;
    const title = usefulTitle(inner) || usefulTitle(cell);
    if (title) return title;
    const link = cell.querySelector("a[href]");
    if (link) return link.href;
    const image = cell.querySelector("img");
    return image ? image.alt?.trim() || image.src : "";
};

const headerValue = (cell) => {
    const name = cell.querySelector(".colName");
    return usefulTitle(name) || usefulTitle(cell) || visibleText(name ?? cell);
};

// The report around a table can use "row" or "cell" classes too, so stop at the table.
const closestWithin = (el, selector, stop) => {
    for (let node = el; node && node !== stop; node = node.parentElement)
        if (node.matches(selector)) return node;
    return null;
};

const isPinned = (el, root) =>
    Boolean(
        closestWithin(el, "[class*='leftPinned'], [class*='LeftPinned']", root),
    );

const ownRows = (container) =>
    [...container.querySelectorAll(ROW)].filter(
        (row) => !closestWithin(row.parentElement, ROW, container),
    );

const ownCells = (row) =>
    [...row.querySelectorAll(CELL)].filter(
        (cell) =>
            !closestWithin(cell.parentElement, CELL, row) &&
            !closestWithin(cell.parentElement, ROW, row),
    );

// Rows carry "block-B index-I", I restarting at 0 in each block of 16 (checked on a live report,
// 24 Dec 2026), so both are needed for the row's place in the page.
const BLOCK_SPAN = 1_000_000;
const rowIndex = (row) => {
    let block = 0;
    let index = null;
    for (const name of row.classList) {
        const match = /^(block|index)-(\d+)$/.exec(name);
        if (match?.[1] === "block") block = Number(match[2]);
        else if (match) index = Number(match[2]);
    }
    return index === null ? null : block * BLOCK_SPAN + index;
};

const findLookerTables = (doc) => {
    const roots = new Set(doc.querySelectorAll(TABLE_ROOT));
    // Older or differently wrapped tables: a .tableBody next to a .headerRow, outside upgraded-table.
    for (const body of doc.querySelectorAll(BODY)) {
        if (body.closest(TABLE_ROOT)) continue;
        let node = body.parentElement;
        for (
            let depth = 0;
            node && depth < 6;
            depth += 1, node = node.parentElement
        ) {
            if (node.querySelector(HEADER_ROW)) {
                roots.add(node);
                break;
            }
        }
    }
    return [...roots]
        .filter(
            (root) =>
                ![...roots].some(
                    (other) => other !== root && other.contains(root),
                ),
        )
        .filter(shownPart);
};

// Screen-reader-only content keeps its size inside a 1px clipping box, so look for the box.
const isClippedAway = (el) => {
    for (
        let node = el.parentElement;
        node && node !== el.ownerDocument.body;
        node = node.parentElement
    ) {
        const style = styleOf(node);
        if (
            style.clip !== "auto" &&
            style.clip !== "" &&
            style.position === "absolute"
        )
            return true;
        if (
            style.clipPath &&
            style.clipPath !== "none" &&
            /inset\(\s*50%|circle\(\s*0/.test(style.clipPath)
        )
            return true;
        if (
            /(hidden|clip)/.test(style.overflow) ||
            /(hidden|clip)/.test(style.overflowX) ||
            /(hidden|clip)/.test(style.overflowY)
        ) {
            const box = node.getBoundingClientRect();
            if (box.width < 4 || box.height < 4) return true;
        }
    }
    return false;
};

const isChart = (el) => {
    const box = el.getBoundingClientRect();
    return (
        box.width >= MIN_CHART_SIZE.width &&
        box.height >= MIN_CHART_SIZE.height &&
        !el.parentElement?.closest("svg") &&
        isVisible(el)
    );
};

// A chart's hidden data table has a labelled group of its own, so take the outermost group.
const componentOf = (el) => {
    let found = null;
    for (
        let node = el.parentElement;
        node && node !== el.ownerDocument.body;
        node = node.parentElement
    ) {
        if (
            node.getAttribute("role") === "group" &&
            node.hasAttribute("aria-label")
        )
            found = node;
    }
    return found;
};

const GRID = "table, [role='table'], [role='grid'], [role='treegrid']";

// For community visualisations. Each chart's hidden screen-reader table is skipped.
const findHtmlTables = (doc, lookerRoots) =>
    [...doc.querySelectorAll(GRID)].filter((el) => {
        if (lookerRoots.some((root) => root.contains(el) || el.contains(root)))
            return false;
        if (el.parentElement?.closest(GRID) || el.closest("svg")) return false;
        if (!isVisible(el) || isClippedAway(el)) return false;
        const component = componentOf(el);
        return (
            !component ||
            ![...component.querySelectorAll("svg, canvas")].some(
                (chart) => !el.contains(chart) && isChart(chart),
            )
        );
    });

const countCharts = (doc, tableRoots) => {
    const components = new Set();
    for (const el of doc.querySelectorAll("svg, canvas")) {
        if (tableRoots.some((root) => root.contains(el)) || !isChart(el))
            continue;
        components.add(componentOf(el) ?? el);
    }
    return components.size;
};

const parsePageLabel = (text) => {
    const numbers =
        (text ?? "")
            .match(/\d[\d.,\s\u00a0\u202f]*/g)
            ?.map((part) => Number(part.replace(/[^\d]/g, ""))) ?? [];
    if (numbers.length < 3) return null;
    const [from, to, total] = numbers.slice(-3);
    return Number.isFinite(from) &&
        Number.isFinite(to) &&
        Number.isFinite(total) &&
        from <= to
        ? { from, to, total }
        : null;
};

const findPageControl = (root, allRoots) => {
    let node = root;
    for (
        let depth = 0;
        node && depth < 5;
        depth += 1, node = node.parentElement
    ) {
        const control = node.querySelector(PAGE_CONTROL);
        if (control) return control;
        const parent = node.parentElement;
        if (
            !parent ||
            allRoots.some((other) => other !== root && parent.contains(other))
        )
            return null;
    }
    return null;
};

// "91 - 100 / 100" is the last page; "1 - 100 / 100+" (total not known yet) isn't.
const isLastPage = (state) =>
    Boolean(
        state.label &&
        state.label.to >= state.label.total &&
        !/\+/.test(state.labelText),
    );

const isDisabled = (button) =>
    !button ||
    button.disabled ||
    button.classList.contains("disabled") ||
    button.getAttribute("aria-disabled") === "true" ||
    button.getAttribute("tabindex") === "-1";

const readHeader = (root) => {
    const rows = [...root.querySelectorAll(HEADER_ROW)].filter(
        (row) => !closestWithin(row.parentElement, HEADER_ROW, root),
    );
    const pinned = rows.filter((row) => isPinned(row, root));
    const center = rows.filter((row) => !isPinned(row, root));
    const cellsOf = (row) => {
        const cells = [...row.querySelectorAll(HEADER_CELL)].filter(
            (cell) => !closestWithin(cell.parentElement, HEADER_CELL, row),
        );
        return (cells.length ? cells : [...row.children]).map(headerValue);
    };
    if (pinned.length && pinned.length === center.length)
        return center.map((row, i) => [...cellsOf(pinned[i]), ...cellsOf(row)]);
    return [...pinned, ...center]
        .map(cellsOf)
        .filter((cells) => cells.some(Boolean));
};

// Pinned and scrolling halves are separate lists, matched by index, else by position.
const readRows = (root) => {
    const body = root.querySelector(BODY) ?? root;
    const center = body.querySelector(".centerColsContainer");
    const pinned = body.querySelector(".leftPinnedColsContainer");
    const centerRows = ownRows(center ?? body).filter(
        (row) => center || !isPinned(row, root),
    );
    const pinnedRows = pinned ? ownRows(pinned) : [];
    const pinnedByIndex = new Map(
        pinnedRows.map((row) => [rowIndex(row), row]),
    );
    return centerRows.map((row, i) => {
        const index = rowIndex(row);
        const partner =
            index !== null && pinnedByIndex.has(index)
                ? pinnedByIndex.get(index)
                : pinnedRows[i];
        const cells = [
            ...(partner ? ownCells(partner).map(cellValue) : []),
            ...ownCells(row).map(cellValue),
        ];
        return { index, cells, blank: !cells.some(Boolean) };
    });
};

const readWindow = (root) =>
    readRows(root)
        .filter((row) => !row.blank)
        .map((row) => row.cells);

const windowKey = (root) => JSON.stringify(readWindow(root));

// Looker can scroll the body with its scrollbar hidden, so overflow: hidden counts too.
const findScrollers = (root) => {
    const inside = [root, ...root.querySelectorAll("*")];
    const around = [];
    for (
        let node = root.parentElement, depth = 0;
        node && node !== root.ownerDocument.body && depth < 8;
        node = node.parentElement, depth += 1
    ) {
        around.push(node);
        if (node.matches(".lego-component, [role='group'][aria-label]")) break;
    }
    const rowCount = root.querySelectorAll(ROW).length;
    return [...inside, ...around]
        .filter(
            (el) =>
                el.clientHeight > 0 &&
                el.scrollHeight > el.clientHeight + 2 &&
                (el.contains(root) || el.querySelector(ROW)),
        )
        .map((el) => ({
            el,
            rows: el.contains(root)
                ? rowCount
                : el.querySelectorAll(ROW).length,
            visible: /(auto|scroll|overlay)/.test(styleOf(el).overflowY)
                ? 1
                : 0,
        }))
        .sort((a, b) => b.visible - a.visible || b.rows - a.rows)
        .map((entry) => entry.el);
};

const spaceBelow = (root) =>
    Math.max(
        0,
        ...[...root.querySelectorAll(".bottom-dummy")].map(
            (el) => el.getBoundingClientRect().height,
        ),
    );

// Looker keeps the scroll offset across page changes, so page 1 can open partway down.
const spaceAbove = (root) =>
    Math.max(
        0,
        ...[...root.querySelectorAll(".top-dummy")].map(
            (el) => el.getBoundingClientRect().height,
        ),
    );

// Joins on whole runs of rows, so a genuinely repeated row keeps both copies. False means no
// overlap, so rows may have been skipped.
const mergeWindow = (rows, keys, window) => {
    const windowKeys = window.map((row) => JSON.stringify(row));
    const max = Math.min(keys.length, windowKeys.length);
    let overlap = 0;
    for (let size = max; size > 0; size -= 1) {
        let same = true;
        for (let i = 0; i < size; i += 1) {
            if (keys[keys.length - size + i] !== windowKeys[i]) {
                same = false;
                break;
            }
        }
        if (same) {
            overlap = size;
            break;
        }
    }
    rows.push(...window.slice(overlap));
    keys.push(...windowKeys.slice(overlap));
    return (
        overlap > 0 || keys.length === windowKeys.length || window.length === 0
    );
};

const createCollector = () => {
    const byIndex = new Map();
    const seen = new Set();
    const rows = [];
    const keys = [];
    let gaps = 0;
    let indexed = true;
    return {
        add(window) {
            if (
                indexed &&
                window.length &&
                window.every((row) => row.index !== null)
            ) {
                for (const row of window) {
                    seen.add(row.index);
                    if (!row.blank) byIndex.set(row.index, row.cells);
                }
                return;
            }
            if (indexed && byIndex.size) {
                // Indexes vanished mid-table: carry on by overlap from what was gathered.
                for (const index of [...byIndex.keys()].sort((a, b) => a - b)) {
                    rows.push(byIndex.get(index));
                    keys.push(JSON.stringify(byIndex.get(index)));
                }
                byIndex.clear();
            }
            indexed = false;
            if (
                !mergeWindow(
                    rows,
                    keys,
                    window.filter((row) => !row.blank).map((row) => row.cells),
                )
            )
                gaps += 1;
        },
        get count() {
            return indexed ? byIndex.size : rows.length;
        },
        result() {
            if (!indexed) return { rows, gaps };
            // Holes in the numbering are rows scrolled past before they were drawn.
            const blocks = new Map();
            for (const key of seen) {
                const block = Math.floor(key / BLOCK_SPAN);
                blocks.set(block, [
                    ...(blocks.get(block) ?? []),
                    key % BLOCK_SPAN,
                ]);
            }
            let holes = 0;
            for (const indexes of blocks.values())
                holes += Math.max(...indexes) + 1 - indexes.length;
            const blockNumbers = [...blocks.keys()];
            if (blockNumbers.length)
                holes +=
                    Math.max(...blockNumbers) -
                    Math.min(...blockNumbers) +
                    1 -
                    blockNumbers.length;
            const indexes = [...byIndex.keys()].sort((a, b) => a - b);
            return {
                rows: indexes.map((index) => byIndex.get(index)),
                gaps: holes > 0 ? holes : 0,
            };
        },
    };
};

// `expected` is the page label's row count, when it has one.
const readAllScrolled = async (root, report, expected = null) => {
    const collector = createCollector();
    const scrollers = findScrollers(root);
    const scroller = scrollers[0] ?? null;
    const view = root.ownerDocument.defaultView;
    const starts = scrollers.map((el) => [el, el.scrollTop]);
    const page = [view.scrollX, view.scrollY];
    const nudge = (el, deltaY = 120) => {
        el.dispatchEvent(new Event("scroll"));
        el.dispatchEvent(
            new WheelEvent("wheel", {
                deltaY,
                bubbles: true,
                cancelable: true,
            }),
        );
    };
    const done = () => expected !== null && collector.count >= expected;

    for (const el of scrollers) {
        el.scrollTop = 0;
        el.dispatchEvent(new Event("scroll"));
    }
    if (scrollers.length) await settle(root);
    for (
        let step = 0;
        step < MAX_SCROLL_STEPS && spaceAbove(root) > 1;
        step += 1
    ) {
        const shown = windowKey(root);
        const first = ownRows(
            root.querySelector(".centerColsContainer") ??
                root.querySelector(BODY) ??
                root,
        )[0];
        if (!first) break;
        first.scrollIntoView({ block: "end" });
        nudge(first.parentElement, -120);
        if (
            !(await waitUntil(
                () => windowKey(root) !== shown,
                SETTLE_MAX_MS,
                30,
            ))
        )
            break;
        await waitForQuiet(root, SETTLE_MAX_MS, SCROLL_QUIET_MS);
    }
    collector.add(readRows(root));
    report?.(collector.count);

    let stuck = 0;
    for (
        let step = 0;
        step < MAX_SCROLL_STEPS && collector.count < MAX_ROWS && !done();
        step += 1
    ) {
        const shown = windowKey(root);
        const more = spaceBelow(root) > 1;
        const atEnd =
            !scroller ||
            scroller.scrollTop + scroller.clientHeight >=
                scroller.scrollHeight - 2;
        if (atEnd && !more) break;

        // Most of a screen per step, keeping some rows in common so the windows can be joined.
        if (scroller && !atEnd) {
            scroller.scrollTop += Math.max(
                24,
                Math.floor(scroller.clientHeight * 0.75),
            );
            nudge(scroller);
        }
        await nextFrame();
        let redrawn = windowKey(root) !== shown;
        if (!redrawn && (more || !atEnd))
            redrawn = await waitUntil(
                () => windowKey(root) !== shown,
                STATIC_CHECK_MS,
                30,
            );
        if (!redrawn && more) {
            const rows = ownRows(
                root.querySelector(".centerColsContainer") ??
                    root.querySelector(BODY) ??
                    root,
            );
            const last = rows[rows.length - 1];
            if (last) {
                last.scrollIntoView({ block: "start" });
                nudge(last.parentElement);
            }
            redrawn = await waitUntil(
                () => windowKey(root) !== shown,
                SETTLE_MAX_MS,
                30,
            );
        }
        if (redrawn) {
            if (more) await waitForQuiet(root, SETTLE_MAX_MS, SCROLL_QUIET_MS);
            collector.add(readRows(root));
            report?.(collector.count);
            stuck = 0;
        } else if (more || !atEnd) {
            stuck += 1;
            if (stuck >= 3) break;
        }
    }
    if (!done()) {
        await settle(root);
        collector.add(readRows(root));
    }

    for (const [el, top] of starts) {
        el.scrollTop = top;
        el.dispatchEvent(new Event("scroll"));
    }
    view.scrollTo(page[0], page[1]);
    return collector.result();
};

const pageState = (root, allRoots) => {
    const control = findPageControl(root, allRoots);
    // A one-page table keeps its paging bar in the page, hidden.
    if (!control || control.classList.contains("hidden") || !isVisible(control))
        return null;
    const labelText =
        control.querySelector(PAGE_LABEL)?.textContent ?? control.textContent;
    return {
        control,
        labelText: labelText.trim(),
        label: parsePageLabel(labelText),
        next: control.querySelector(PAGE_NEXT),
        back: control.querySelector(PAGE_BACK),
    };
};

// Looker blanks the table while the next page loads, so an empty table never counts as turned.
const turnPage = async (root, allRoots, button) => {
    const beforeLabel = pageState(root, allRoots)?.labelText;
    const beforeRows = windowKey(root);
    button.click();
    const turned = await waitUntil(() => {
        const rows = windowKey(root);
        const now = pageState(root, allRoots);
        const labelMoved = Boolean(now?.label) && now.labelText !== beforeLabel;
        // If no rows could be read before the click, a new page label is the only signal.
        if (beforeRows === "[]") return labelMoved;
        if (rows === "[]" || rows === beforeRows) return false;
        return !now?.label || labelMoved;
    }, PAGE_TURN_TIMEOUT_MS);
    await settle(root);
    return turned;
};

const csvField = (value) => {
    const text = String(value ?? "");
    return /[",\r\n]/.test(text) || /^\s|\s$/.test(text)
        ? `"${text.replace(/"/g, '""')}"`
        : text;
};

const toCsv = (rows) => {
    const width = Math.max(0, ...rows.map((row) => row.length));
    return (
        rows
            .map((row) =>
                Array.from({ length: width }, (_, i) => csvField(row[i])).join(
                    ",",
                ),
            )
            .join("\r\n") + "\r\n"
    );
};

// Looker's optional row numbers ("1.", "2.") are cells with no header. Name that column "#".
const alignHeader = (header, body) => {
    if (!header.length || !body.length) return header;
    const last = header[header.length - 1];
    const extra = body[0].length - last.length;
    const numbered =
        extra === 1 &&
        body.every(
            (row) => row.length === last.length + 1 && /^\d+\.?$/.test(row[0]),
        );
    return numbered ? [...header.slice(0, -1), ["#", ...last]] : header;
};

const safeFileName = (text) =>
    text
        .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-")
        .replace(/\s+/g, " ")
        .replace(/^[\s.-]+|[\s.-]+$/g, "")
        .slice(0, 120) || "looker-studio";

const reportName = () =>
    document.title
        .replace(/\s*[-–]\s*(Looker|Data) Studio\s*$/i, "")
        .replace(/\s*›\s*/g, " - ");

// Excel opens UTF-8 CSVs correctly only with a byte-order mark.
const download = (fileName, text, type = "text/csv;charset=utf-8") => {
    const url = URL.createObjectURL(new Blob(["\ufeff", text], { type }));
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.style.display = "none";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

const tableIds = new WeakMap();
let nextTableId = 1;
const idFor = (el) => {
    if (!tableIds.has(el)) tableIds.set(el, nextTableId++);
    return tableIds.get(el);
};

const statuses = new Map();
let busy = false;
let notify = () => {};

const setStatus = (id, tone, text) => {
    statuses.set(id, { tone, text });
    notify();
};

const describeTable = (entry) => {
    const header = entry.kind === "looker" ? readHeader(entry.el) : [];
    const columns = header.length
        ? header[header.length - 1]
        : entry.kind === "looker"
          ? (readWindow(entry.el)[0] ?? [])
          : [];
    const page =
        entry.kind === "looker" ? pageState(entry.el, entry.allRoots) : null;
    const rendered =
        entry.kind === "looker"
            ? readWindow(entry.el).length
            : readHtmlTable(entry.el).length;
    return { ...entry, columns, page: page?.label ?? null, rendered };
};

// Reports embedded from another site, or sandboxed, can't be read, so they're listed instead.
const MAX_FRAME_DEPTH = 4;
const MIN_FRAME_SIZE = { width: 120, height: 80 };

const frameDocument = (frame) => {
    try {
        const doc = frame.contentDocument;
        return doc?.body ? doc : null;
    } catch {
        return null;
    }
};

const collectDocuments = () => {
    const readable = [];
    const blocked = [];
    const visit = (doc, offset, depth) => {
        readable.push({ doc, offset });
        if (depth >= MAX_FRAME_DEPTH) return;
        for (const frame of doc.querySelectorAll("iframe, frame")) {
            const box = frame.getBoundingClientRect();
            if (
                box.width < MIN_FRAME_SIZE.width ||
                box.height < MIN_FRAME_SIZE.height ||
                !isVisible(frame)
            )
                continue;
            const inner = frameDocument(frame);
            const at = {
                top: offset.top + box.top,
                left: offset.left + box.left,
            };
            if (inner) visit(inner, at, depth + 1);
            else
                blocked.push({
                    frame,
                    src: frame.src || frame.getAttribute("src") || "",
                    at,
                });
        }
    };
    visit(document, { top: scrollY, left: scrollX }, 0);
    return { readable, blocked };
};

const hostOf = (src) => {
    try {
        return new URL(src, location.href).hostname || "another site";
    } catch {
        return "another site";
    }
};

const scanPage = () => {
    const { readable, blocked } = collectDocuments();
    const entries = [];
    let charts = 0;
    for (const { doc, offset } of readable) {
        const lookerRoots = findLookerTables(doc);
        const htmlTables = findHtmlTables(doc, lookerRoots);
        const allRoots = [...lookerRoots, ...htmlTables];
        const position = (el) => {
            const box = (shownPart(el) ?? el).getBoundingClientRect();
            return [
                Math.round(offset.top + box.top),
                Math.round(offset.left + box.left),
            ];
        };
        entries.push(
            ...lookerRoots.map((el) => ({
                el,
                kind: "looker",
                allRoots: lookerRoots,
                at: position(el),
                framed: doc !== document,
            })),
            ...htmlTables.map((el) => ({
                el,
                kind: "html",
                allRoots,
                at: position(el),
                framed: doc !== document,
            })),
        );
        charts += countCharts(doc, allRoots);
    }
    const tables = entries
        .sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1])
        .map((entry, index) =>
            describeTable({ ...entry, id: idFor(entry.el), number: index + 1 }),
        );
    const embeds = blocked
        .sort((a, b) => a.at.top - b.at.top || a.at.left - b.at.left)
        .map(({ frame, src }) => ({
            frame,
            src,
            host: hostOf(src),
            openable: /^https?:\/\//i.test(src),
        }));
    return {
        tables,
        charts,
        embeds,
        documents: readable.map((r) => r.doc),
        title: reportName(),
    };
};

const signatureOf = (scan) =>
    JSON.stringify([
        scan.charts,
        scan.embeds.map((e) => e.src),
        scan.tables.map((t) => [t.id, t.columns, t.page, t.rendered]),
        [...statuses.entries()],
        busy,
    ]);

const readHtmlTable = (el) => {
    if (el.tagName === "TABLE") {
        return [...el.rows].map((row) =>
            [...row.cells].flatMap((cell) => [
                visibleText(cell),
                ...Array(Math.max(0, cell.colSpan - 1)).fill(""),
            ]),
        );
    }
    return [...el.querySelectorAll("[role='row']")].map((row) =>
        [
            ...row.querySelectorAll(
                "[role='columnheader'], [role='rowheader'], [role='gridcell'], [role='cell']",
            ),
        ].map(visibleText),
    );
};

const formatCount = (n) => n.toLocaleString();
const rowsText = (n) => `${formatCount(n)} row${n === 1 ? "" : "s"}`;

const collectLookerTable = async (table, allPages) => {
    const { el: root, allRoots, id } = table;
    const header = readHeader(root);
    const body = [];
    const warnings = [];
    let pages = 0;
    let gaps = 0;
    let state = pageState(root, allRoots);
    const paged = Boolean(allPages && state?.next);

    if (paged && state.label && state.label.from > 1 && state.back) {
        setStatus(id, "accent", "Going back to the first page…");
        for (
            let guard = 0;
            guard < MAX_PAGES &&
            state?.label &&
            state.label.from > 1 &&
            !isDisabled(state.back);
            guard += 1
        ) {
            if (!(await turnPage(root, allRoots, state.back))) break;
            state = pageState(root, allRoots);
        }
    }

    let pageSize = null;
    for (;;) {
        pages += 1;
        const label = state?.label;
        pageSize ??= label ? label.to - label.from + 1 : null;
        const where =
            paged && label
                ? `page ${pages}${label.total && pageSize ? ` of ${Math.ceil(label.total / pageSize)}` : ""}`
                : "the table";
        const expected =
            label && !/\+/.test(state.labelText)
                ? label.to - label.from + 1
                : null;
        const result = await readAllScrolled(
            root,
            (count) =>
                setStatus(
                    id,
                    "accent",
                    `Reading ${where}… ${formatCount(body.length + count)} rows`,
                ),
            expected,
        );
        if (expected !== null && result.rows.length !== expected)
            warnings.push(
                `page ${pages} gave ${formatCount(result.rows.length)} of its ${formatCount(expected)} rows`,
            );
        body.push(...result.rows);
        gaps += result.gaps;
        if (!paged || pages >= MAX_PAGES || body.length >= MAX_ROWS) break;
        state = pageState(root, allRoots);
        if (!state || isDisabled(state.next) || isLastPage(state)) break;
        setStatus(
            id,
            "accent",
            `Opening page ${pages + 1}… ${formatCount(body.length)} rows so far`,
        );
        if (!(await turnPage(root, allRoots, state.next))) {
            warnings.push(
                `stopped at page ${pages + 1}: the table didn't change after clicking next`,
            );
            break;
        }
        state = pageState(root, allRoots);
    }

    const total = paged ? state?.label?.total : null;
    if (gaps)
        warnings.push(
            "some rows may be missing where the table scrolled faster than it drew",
        );
    if (body.length >= MAX_ROWS)
        warnings.push(`stopped at ${formatCount(MAX_ROWS)} rows`);
    if (total != null && body.length !== total)
        warnings.push(
            `the table says ${formatCount(total)} rows, ${formatCount(body.length)} were read`,
        );
    return {
        rows: [...alignHeader(header, body), ...body],
        bodyCount: body.length,
        pages,
        paged,
        warnings,
    };
};

const exportTable = async (table, scan, { allPages = true } = {}) => {
    const { id, number } = table;
    setStatus(id, "accent", "Reading…");
    try {
        if (!table.el.isConnected)
            throw new Error(
                "This table is no longer on the page. Press ↻ and try again.",
            );
        const result =
            table.kind === "looker"
                ? await collectLookerTable(table, allPages)
                : {
                      rows: readHtmlTable(table.el),
                      bodyCount: Math.max(
                          0,
                          readHtmlTable(table.el).length - 1,
                      ),
                      pages: 1,
                      paged: false,
                      warnings: [],
                  };
        if (result.bodyCount === 0) {
            setStatus(
                id,
                "down",
                "No rows to save. The table is empty right now.",
            );
            return false;
        }
        const label =
            !allPages && table.kind === "looker"
                ? pageState(table.el, table.allRoots)?.label
                : null;
        const part = label ? ` - rows ${label.from}-${label.to}` : "";
        download(
            `${safeFileName(`${scan.title} - table ${number}${part}`)}.csv`,
            toCsv(result.rows),
        );
        const pagesNote = result.paged
            ? ` from ${result.pages} page${result.pages === 1 ? "" : "s"}`
            : "";
        const lastPage =
            result.paged && result.pages > 1
                ? " The table is left on its last page."
                : "";
        if (result.warnings.length) {
            setStatus(
                id,
                "down",
                `Saved ${rowsText(result.bodyCount)}${pagesNote}, but ${result.warnings.join("; ")}.${lastPage}`,
            );
        } else {
            setStatus(
                id,
                "up",
                `Saved ${rowsText(result.bodyCount)}${pagesNote}.${lastPage}`,
            );
        }
        return true;
    } catch (error) {
        console.error("[bookmarklet-widget:looker-studio-tables]", error);
        setStatus(id, "down", error.message);
        return false;
    }
};

const runExclusive = async (job) => {
    if (busy) return;
    busy = true;
    notify();
    try {
        await job();
    } finally {
        busy = false;
        notify();
    }
};

// Structure only, never text, so a missed table can be diagnosed without sharing the data.
const saveOutline = () => {
    const describe = (el) =>
        `${el.tagName.toLowerCase()}${[...el.classList].map((name) => `.${name}`).join("")}` +
        `${el.getAttribute("role") ? `[role=${el.getAttribute("role")}]` : ""}${el.hasAttribute("title") ? "[title]" : ""}` +
        `${[...el.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.nodeValue.trim()) ? " #text" : ""}` +
        `${el.scrollHeight > el.clientHeight + 2 && el.clientHeight > 0 ? ` {scroll ${el.scrollTop}/${el.scrollHeight}/${el.clientHeight} ${styleOf(el).overflowY}}` : ""}` +
        `${/dummy/.test(el.className) ? ` {h ${Math.round(el.getBoundingClientRect().height)}}` : ""}`;
    const lines = [];
    const walk = (el, depth) => {
        if (depth > 30) return;
        lines.push(`${"  ".repeat(depth)}${describe(el)}`);
        const children = [...el.children];
        const shown =
            children.length > 4
                ? [...children.slice(0, 3), children[children.length - 1]]
                : children;
        shown.forEach((child, i) => {
            if (children.length > 4 && i === 3)
                lines.push(
                    `${"  ".repeat(depth + 1)}... ${children.length - 4} more`,
                );
            walk(child, depth + 1);
        });
    };
    const docs = collectDocuments().readable.map((entry) => entry.doc);
    const all = docs.flatMap((doc) =>
        [
            ...doc.querySelectorAll(
                "div.lego-component, [role='group'][aria-label]",
            ),
        ].filter(
            (el, _, list) =>
                !list.some((other) => other !== el && other.contains(el)),
        ),
    );
    const tableLike = all.filter(
        (el) =>
            /table/i.test(el.className) ||
            el.querySelector("[class*='table' i]"),
    );
    const components = tableLike.length
        ? tableLike
        : all.length
          ? all
          : docs.map((doc) => doc.body);
    components.forEach((component, i) => {
        lines.push(`# component ${i + 1}`);
        walk(component, 0);
    });
    download(
        `${safeFileName(`${reportName()} - outline`)}.txt`,
        `${location.hostname}\n${lines.join("\n")}\n`,
        "text/plain;charset=utf-8",
    );
};

const flash = (table) => {
    const el = shownPart(table) ?? table;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    const { outline, outlineOffset } = el.style;
    Object.assign(el.style, {
        outline: "3px solid #7c5cfc",
        outlineOffset: "2px",
    });
    setTimeout(() => Object.assign(el.style, { outline, outlineOffset }), 1600);
};

const tableSummary = (table) => {
    const columns = table.columns.filter(Boolean);
    const preview =
        columns.slice(0, 4).join(", ") + (columns.length > 4 ? "…" : "");
    const count = `${table.columns.length} column${table.columns.length === 1 ? "" : "s"}`;
    const rows = table.page
        ? `${formatCount(table.page.total)} rows over pages`
        : table.kind === "looker"
          ? `${formatCount(table.rendered)}${table.rendered ? "+" : ""} rows shown`
          : `${formatCount(Math.max(0, table.rendered - 1))} rows`;
    return [count, rows, preview].filter(Boolean).join(" · ");
};

const tableRow = (h, table, scan) => {
    const status = statuses.get(table.id);
    const pagedExtra =
        table.page &&
        h(
            "button",
            {
                class: "bmw-link",
                disabled: busy,
                title: "Save only the page the table is showing now",
                onclick: () =>
                    runExclusive(() =>
                        exportTable(table, scan, { allPages: false }),
                    ),
            },
            "this page only",
        );
    return h(
        "li",
        { class: "bmw-list", style: "gap: 2px" },
        h(
            "div",
            { class: "bmw-row" },
            h(
                "span",
                { class: "bmw-row-main" },
                h("strong", {}, `Table ${table.number}`),
                h(
                    "span",
                    { class: "bmw-sub", title: table.columns.join(", ") },
                    tableSummary(table),
                ),
            ),
            h(
                "button",
                {
                    class: "bmw-small",
                    title: "Scroll the report to this table",
                    onclick: () => flash(table.el),
                },
                "Show",
            ),
            h(
                "button",
                {
                    class: "bmw-small",
                    "data-tone": "accent",
                    disabled: busy,
                    title: table.page
                        ? "Save every page of this table as a CSV"
                        : "Save this table as a CSV",
                    onclick: () => runExclusive(() => exportTable(table, scan)),
                },
                "CSV",
            ),
        ),
        (status || pagedExtra) &&
            h(
                "p",
                { class: "bmw-hint", style: "padding: 0 8px" },
                status &&
                    h(
                        "span",
                        {
                            class:
                                status.tone === "up"
                                    ? "bmw-up"
                                    : status.tone === "down"
                                      ? "bmw-down"
                                      : "",
                        },
                        status.text,
                    ),
                status && pagedExtra && " ",
                pagedExtra,
            ),
    );
};

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

const embedList = (h, scan) =>
    h(
        "section",
        {},
        h(
            "p",
            { class: "bmw-section-title" },
            `${plural(scan.embeds.length, "embedded frame")} it can't read`,
        ),
        h(
            "ul",
            { class: "bmw-list" },
            scan.embeds.map((embed) =>
                h(
                    "li",
                    { class: "bmw-row" },
                    h(
                        "span",
                        { class: "bmw-row-main" },
                        h("strong", {}, `From ${embed.host}`),
                        h(
                            "span",
                            { class: "bmw-sub", title: embed.src },
                            "Open it on its own, then click the bookmark there.",
                        ),
                    ),
                    h(
                        "button",
                        {
                            class: "bmw-small",
                            title: "Scroll the report to this frame",
                            onclick: () => flash(embed.frame),
                        },
                        "Show",
                    ),
                    embed.openable &&
                        h(
                            "button",
                            {
                                class: "bmw-small",
                                "data-tone": "accent",
                                title: embed.src,
                                onclick: () =>
                                    window.open(
                                        embed.src,
                                        "_blank",
                                        "noopener",
                                    ),
                            },
                            "Open",
                        ),
                ),
            ),
        ),
    );

const render = (scan, { h }) => {
    const chartNote = plural(scan.charts, "chart");
    if (!scan.tables.length && scan.embeds.length) {
        const hosts = [...new Set(scan.embeds.map((embed) => embed.host))].join(
            ", ",
        );
        return [
            h(
                "section",
                { class: "bmw-row" },
                h(
                    "span",
                    { class: "bmw-row-main", style: "white-space: normal" },
                    h("strong", {}, "No tables it can read on this page."),
                    h(
                        "span",
                        { class: "bmw-sub" },
                        `The page shows content embedded from ${hosts}, in a frame the browser doesn't let bookmarklets look inside. Any table there belongs to that page.`,
                    ),
                ),
            ),
            embedList(h, scan),
        ];
    }
    if (!scan.tables.length) {
        return scan.charts
            ? h(
                  "section",
                  { class: "bmw-row" },
                  h(
                      "span",
                      { class: "bmw-row-main", style: "white-space: normal" },
                      h(
                          "strong",
                          {},
                          "Only charts are present, no tables were found.",
                      ),
                      h(
                          "span",
                          { class: "bmw-sub" },
                          `${chartNote} on this page. Charts aren't exported yet.`,
                      ),
                  ),
              )
            : h(
                  "section",
                  { class: "bmw-row" },
                  h(
                      "span",
                      { class: "bmw-row-main", style: "white-space: normal" },
                      h(
                          "strong",
                          {},
                          "No tables or charts were found on this page.",
                      ),
                      h(
                          "span",
                          { class: "bmw-sub" },
                          "If the report is still loading, this updates by itself once it's done.",
                      ),
                  ),
              );
    }
    return [
        h(
            "section",
            {},
            h(
                "p",
                { class: "bmw-section-title" },
                `${scan.tables.length} table${scan.tables.length === 1 ? "" : "s"} on this page`,
            ),
            h(
                "ul",
                { class: "bmw-list" },
                scan.tables.map((table) => tableRow(h, table, scan)),
            ),
        ),
        scan.charts > 0 &&
            h(
                "p",
                { class: "bmw-hint" },
                `${chartNote} skipped. Only tables are exported for now.`,
            ),
        scan.embeds.length > 0 && embedList(h, scan),
    ];
};

let lastScan = null;

const footer = ({ h }) =>
    h(
        "div",
        { class: "bmw-form", style: "align-items: center" },
        h(
            "button",
            {
                class: "bmw-button",
                title: "Save every table on this page, one CSV each",
                onclick: () =>
                    runExclusive(async () => {
                        const scan = lastScan ?? scanPage();
                        for (const table of scan.tables)
                            await exportTable(table, scan);
                    }),
            },
            "Save all tables",
        ),
        h("span", { class: "bmw-spacer" }),
        h(
            "button",
            {
                class: "bmw-link",
                title: "Save the page's element structure (no data) to report a missed table",
                onclick: saveOutline,
            },
            "Missed a table?",
        ),
    );

// Re-scan when the report changes, but only redraw when what the widget shows would change.
const subscribe = (onChange) => {
    let pending = 0;
    let lastSignature = "";
    const check = () => {
        pending = 0;
        const signature = signatureOf(scanPage());
        if (signature !== lastSignature) {
            lastSignature = signature;
            onChange();
        }
    };
    const throttled = () => {
        if (!pending) pending = setTimeout(check, CHANGE_THROTTLE_MS);
    };
    notify = () => {
        lastSignature = "";
        throttled();
    };
    // Frames load on their own schedule, so look for new ones every few seconds.
    const observer = new MutationObserver(throttled);
    const watched = new WeakSet();
    const watchDocuments = () => {
        for (const { doc } of collectDocuments().readable) {
            if (watched.has(doc)) continue;
            watched.add(doc);
            observer.observe(doc.body, {
                childList: true,
                subtree: true,
                characterData: true,
            });
        }
    };
    watchDocuments();
    const framePoll = setInterval(() => {
        watchDocuments();
        throttled();
    }, FRAME_POLL_MS);
    window.addEventListener("resize", throttled);
    return () => {
        observer.disconnect();
        clearInterval(framePoll);
        window.removeEventListener("resize", throttled);
        clearTimeout(pending);
        notify = () => {};
    };
};

const fetchState = async () => {
    lastScan = scanPage();
    return lastScan;
};

createWidget({
    id: "looker-studio-tables",
    title: "Looker Studio · tables",
    intervalMs: POLL_FALLBACK_MS,
    host: /^(lookerstudio|datastudio)\.google\.com$/,
    homeUrl: "https://lookerstudio.google.com/",
    fetchState,
    render,
    footer,
    subscribe,
    switchable: true,
}).catch((error) =>
    console.error(
        "[bookmarklet-widget:looker-studio-tables] failed to start",
        error,
    ),
);
