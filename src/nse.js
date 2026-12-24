// bookmarklet: 📈 NSE watchlist
// about: On nseindia.com. Whether the market is open, NIFTY 50, BANK and IT, and a watchlist you can add symbols to. Updates every 30 seconds.
// added: 2026-12-21
// updated: 2026-12-21
import { createWidget, fetchOk, HttpError } from "./widget-shell.js";

// NSE's own frontend endpoints (checked 21 Dec 2026; nseindia.com 301s to nseindia.in).
// Paths are relative so the widget works on either host. The new site reads quotes from
// GetQuoteApi?functionName=getSymbolData instead, and an unknown symbol there gives 404.

const MARKET_STATUS = "/api/marketStatus";
const INDICES = "/api/NextApi/apiClient?functionName=getIndexData&type=All";
const quoteUrl = (symbol) =>
    `/api/NextApi/apiClient/GetQuoteApi?functionName=getSymbolData&marketType=N&series=EQ&symbol=${encodeURIComponent(symbol)}`;

const SHOWN_INDICES = ["NIFTY 50", "NIFTY BANK", "NIFTY IT"];
const WATCHLIST_KEY = "bmw.nse.watchlist";
const DEFAULT_WATCHLIST = ["RELIANCE", "TCS", "HDFCBANK", "INFY"];
const SYMBOL_PATTERN = /^[A-Z0-9&_-]{1,20}$/;
const POLL_MS = 30_000;

const readWatchlist = () => {
    const raw = localStorage.getItem(WATCHLIST_KEY);
    return raw ? JSON.parse(raw) : DEFAULT_WATCHLIST;
};

const saveWatchlist = (symbols) =>
    localStorage.setItem(WATCHLIST_KEY, JSON.stringify(symbols));

const getJson = async (url) => (await fetchOk(url)).json();

const fetchMarket = async () => {
    const { marketState } = await getJson(MARKET_STATUS);
    return marketState.find((entry) => entry.market === "Capital Market");
};

const fetchIndices = async () => {
    const { data } = await getJson(INDICES);
    return SHOWN_INDICES.map((name) =>
        data.find((entry) => entry.indexName === name),
    ).filter(Boolean);
};

const fetchQuote = async (symbol) => {
    const { equityResponse } = await getJson(quoteUrl(symbol));
    const { metaData, orderBook } = equityResponse[0];
    return {
        symbol,
        name: metaData.companyName,
        last: orderBook.lastPrice,
        change: metaData.change,
        pChange: metaData.pChange,
    };
};

// A bad symbol shouldn't blank the whole widget, so each quote settles on its own. A blocked
// request (401/403) still fails the whole refresh, since every other quote is blocked too.
const fetchQuotes = async (symbols) => {
    const results = await Promise.allSettled(symbols.map(fetchQuote));
    return results.map((result, i) => {
        if (result.status === "fulfilled") return result.value;
        if (result.reason instanceof HttpError && result.reason.status === 404)
            return { symbol: symbols[i], missing: true };
        throw result.reason;
    });
};

const fetchState = async () => {
    const [market, indices, quotes] = await Promise.all([
        fetchMarket(),
        fetchIndices(),
        fetchQuotes(readWatchlist()),
    ]);
    return { market, indices, quotes };
};

const formatPrice = (value) =>
    value.toLocaleString("en-IN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    });

const changeBadge = (h, pChange) =>
    h(
        "span",
        { class: "bmw-badge", "data-tone": pChange >= 0 ? "up" : "down" },
        `${pChange >= 0 ? "+" : ""}${pChange.toFixed(2)}%`,
    );

const priceRow = (h, { label, sub, last, pChange }, action) =>
    h(
        "li",
        { class: "bmw-item" },
        h(
            "div",
            { class: "bmw-row" },
            h(
                "span",
                { class: "bmw-row-main" },
                h("strong", {}, label),
                sub && h("span", { class: "bmw-sub" }, sub),
            ),
            h("span", { class: "bmw-num" }, formatPrice(last)),
            changeBadge(h, pChange),
        ),
        action,
    );

const removeButton = (h, symbol, refresh) =>
    h(
        "button",
        {
            class: "bmw-link",
            title: `Remove ${symbol}`,
            "aria-label": `Remove ${symbol}`,
            onclick: () => {
                saveWatchlist(readWatchlist().filter((s) => s !== symbol));
                refresh();
            },
        },
        "✕",
    );

const marketRow = (h, market) => {
    const open = market.marketStatus === "Open";
    return h(
        "section",
        { class: "bmw-row" },
        h(
            "span",
            { class: "bmw-row-main" },
            h("strong", {}, "Capital market"),
            h(
                "span",
                { class: "bmw-sub" },
                `${market.marketStatusMessage} · ${market.tradeDate}`,
            ),
        ),
        h(
            "span",
            { class: "bmw-badge", "data-tone": open ? "up" : undefined },
            open ? "Open" : market.marketStatus,
        ),
    );
};

const quoteRow = (h, quote, refresh) =>
    quote.missing
        ? h(
              "li",
              { class: "bmw-item" },
              h(
                  "div",
                  { class: "bmw-row" },
                  h(
                      "span",
                      { class: "bmw-row-main" },
                      h("strong", {}, quote.symbol),
                      h("span", { class: "bmw-sub" }, "Not found on NSE"),
                  ),
              ),
              removeButton(h, quote.symbol, refresh),
          )
        : priceRow(
              h,
              {
                  label: quote.symbol,
                  sub: quote.name,
                  last: quote.last,
                  pChange: quote.pChange,
              },
              removeButton(h, quote.symbol, refresh),
          );

const render = ({ market, indices, quotes }, { h, refresh }) =>
    [
        market && marketRow(h, market),
        h(
            "section",
            {},
            h("p", { class: "bmw-section-title" }, "Indices"),
            h(
                "ul",
                { class: "bmw-list" },
                indices.map((index) =>
                    priceRow(h, {
                        label: index.indexName,
                        last: index.last,
                        pChange: index.percChange,
                    }),
                ),
            ),
        ),
        h(
            "section",
            {},
            h("p", { class: "bmw-section-title" }, "Watchlist"),
            quotes.length
                ? h(
                      "ul",
                      { class: "bmw-list" },
                      quotes.map((quote) => quoteRow(h, quote, refresh)),
                  )
                : h("p", { class: "bmw-muted" }, "Empty. Add a symbol below."),
        ),
    ].filter(Boolean);

const footer = ({ h, refresh }) => {
    const input = h("input", {
        class: "bmw-input",
        placeholder: "Add symbol, e.g. SBIN",
        "aria-label": "Symbol to add",
        maxlength: 20,
    });
    return h(
        "form",
        {
            class: "bmw-form",
            onsubmit: (event) => {
                event.preventDefault();
                const symbol = input.value.trim().toUpperCase();
                if (!SYMBOL_PATTERN.test(symbol)) return;
                const symbols = readWatchlist();
                if (!symbols.includes(symbol))
                    saveWatchlist([...symbols, symbol]);
                input.value = "";
                refresh();
            },
        },
        input,
        h("button", { class: "bmw-button", type: "submit" }, "Add"),
    );
};

const describeError = (error) =>
    error instanceof HttpError && (error.status === 401 || error.status === 403)
        ? "NSE blocked the request. Reload the NSE tab, then press ↻."
        : error.message;

createWidget({
    id: "nse-watchlist",
    title: "NSE · watchlist",
    intervalMs: POLL_MS,
    host: /(^|\.)nseindia\.(com|in)$/,
    homeUrl: "https://www.nseindia.com/",
    fetchState,
    render,
    footer,
    describeError,
}).catch((error) =>
    console.error("[bookmarklet-widget:nse-watchlist] failed to start", error),
);
