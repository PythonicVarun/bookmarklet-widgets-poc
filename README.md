# Bookmarklet Widgets

Always-on-top status widgets you open with a single bookmark click. No extension, no server, no sign-in flow. Each widget reads data from the site you're already logged into and pops it out into a Picture-in-Picture window that stays visible while you switch tabs or apps.

**Install:** open https://pythonicvarun.github.io/bookmarklet-widgets-poc/ and drag a button to your bookmarks bar. Needs Chrome or Edge 116+ for the pop-out window; other browsers get an in-page panel.

## Widgets

- **Gmail**: threads waiting on your reply, mail you sent that's had no answer for 2+ days, and unread mail, with Gmail's own nudges ranked first. Click a row to open the thread, ✓ to hide it until something new arrives.
- **NSE**: whether the market is open, NIFTY 50, BANK and IT, and a watchlist you can add symbols to. Updates every 30 seconds.
- **Gemini**, **ChatGPT** and **Claude**: whether the open chat is still answering, how long it took, and the start of the reply. Flashes when an answer lands while you're in another tab.

## Known limits

- Closing the site's tab closes the widget, since the pop-out window belongs to that tab.
- One widget per site. Browsers don't let one site read another.
- Reloading the page removes the widget. On NSE, moving between pages reloads it.
- Gmail connects by briefly running a search in your Gmail tab and jumping back.
- Widgets read each site's own internals, so a redesign can break one until it's updated.

## Development

Sources are ES modules in `src/`. `uv run build.py` bundles each widget with esbuild (via `npx`) and writes the bookmarklets into `index.html`. Each widget file starts with a `// bookmarklet: <name>` line and a `// about: <text>` line, which become its button and description on the install page.

## License

MIT
