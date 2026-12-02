# ZYREX - personal WhatsApp assistant

Own bot on Baileys. No forks, no pairing website: it asks WhatsApp for the pairing code itself.

## Deploy (panel)
1. Put this whole repository on GitHub (e.g. `CodexABQ/Zyrex`, branch `main`).
2. On the panel, upload `panel/index.js` as `index.js` (keep `database/`, `media/`, `session/` if you have them).
3. Start. The loader pulls the repo, installs, runs `bot.js`, and prints a PAIRING CODE:
   WhatsApp > Settings > Linked devices > Link with phone number.
4. Send `.menu`. If it ignores you, send `.whoami`.

Private repo? Add `GITHUB_TOKEN=...` to `config.env`.

## Updating
Push to the repo, then on WhatsApp: `.update` (what changed) and `.update now`. The bot restarts, the loader pulls the new version.
It also tells you when a new commit lands (checked every 6 hours).

## Keep when redeploying
`database/` (marketplace + settings), `media/` (marketplace photos), `session/` (WhatsApp login), `config.env`.

## config.env
`OWNER_NUMBER`, `PAIR_NUMBER`, `PREFIX`, `MODE` (public/private), `BOT_NAME`, `TIMEZONE` (used by every reminder and daily message), `SUDO_NUMBERS` (extra trusted numbers, comma separated), `STICKER_AUTHOR`, `WA_VERSION` (force a WhatsApp version if linking fails with 405).

Everything the bot adds is free: no paid keys. Weather uses Open-Meteo, search uses DuckDuckGo and Wikipedia, rates come from open.er-api.com, trivia from Open Trivia DB (all without keys). `GROQ_API_KEY` is optional.

## Commands
Send `.menu` for the categories, `.menu <category>` for its commands, `.help <command>` for usage, access and examples.

See the full command list and usage in the repository files. The bot is ready for deployment once all source files are present.
