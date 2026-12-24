# Bookmarklet Widgets

Always-on-top status widgets you open with a single bookmark click. No extension, no server, no sign-in flow. Each widget reads data from the site you're already logged into and pops it out into a Picture-in-Picture window that stays visible while you switch tabs or apps.

**Install:** open https://pythonicvarun.github.io/bookmarklet-widgets-poc/ and drag a button to your bookmarks bar. Needs Chrome or Edge 116+ for the pop-out window; other browsers get an in-page panel.

## Widgets

- **Gmail**: threads waiting on your reply, mail you sent that's had no answer for 2+ days, and unread mail, with Gmail's own nudges ranked first. Click a row to open the thread, ✓ to hide it until something new arrives.
- **NSE**: whether the market is open, NIFTY 50, BANK and IT, and a watchlist you can add symbols to. Updates every 30 seconds.
- **Gemini**, **ChatGPT** and **Claude**: whether the open chat is still answering, how long it took, and the start of the reply. Flashes when an answer lands while you're in another tab.
- **Loop camera** (Google Meet): adds a "Loop camera" to Meet's camera menu. Pick it once, then switch from the widget between your real camera and short clips of yourself (15, 30 or 60 seconds, played in a natural-looking loop). Switches can crossfade, and it warns you when your mic is on while a clip is showing. Clips are kept in your browser and never uploaded. ⤓ in the header moves the widget inside the Meet page instead of a pop-out.
- **Looker Studio tables**: lists every table on the report page and saves each one as a CSV. It scrolls and pages through the table so you get every row, then checks the count against the table's own total. Charts are skipped for now, and a page with only charts says so.

## Known limits

- Closing the site's tab closes the widget, since the pop-out window belongs to that tab.
- One widget per site. Browsers don't let one site read another.
- Reloading the page removes the widget. On NSE, moving between pages reloads it.
- Gmail connects by briefly running a search in your Gmail tab and jumping back.
- Widgets read each site's own internals, so a redesign can break one until it's updated.
- Looker Studio tables runs on lookerstudio.google.com or datastudio.google.com. It reads reports embedded on the page when the frame allows it, and otherwise offers to open that frame on its own. Values are saved as the report shows them, so 1.2K stays 1.2K.
- Loop camera needs Chrome, Edge or Brave. Reloading Meet removes "Loop camera" from its camera menu until you click the bookmark again.

## Development

Sources are ES modules in `src/`. `uv run build.py` bundles each widget with esbuild (via `npx`) and builds the site into `_site/`: the main page listing every widget, plus a page per widget at `/<name>/` (for example `/loop-cam/`). Each widget file starts with a `// bookmarklet: <name>` line and a `// about: <text>` line, which become its button and description, then `// added: YYYY-MM-DD` and `// updated: YYYY-MM-DD` lines. The main page lists widgets newest first by their added date, so a new one goes on top without moving the rest. Bump `updated` when you change a widget. A widget's own page is `pages/_template.html` filled in with the details in `pages/<name>.html`, and the build fails if that file is missing.

## License

MIT
