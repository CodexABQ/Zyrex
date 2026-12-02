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

| Category | Commands |
|---|---|
| general | `.menu .help .ping .version` |
| groups (admin) | `.kick .add .promote .demote .tagall .hidetag .mute .unmute .lock .unlock .link .revoke .setname .setdesc .welcome .goodbye .antilink .warn .unwarn .maxwarns .setrules .gconfig` + `.ginfo .admins .rules .warnings` (everyone) |
| security | `.addsudo .delsudo .sudolist` (owner) `.ban .unban .banlist` (sudo) `.perm .perms .disable .enable` (owner) |
| utilities | `.calc .convert .currency .time .countdown .password .pick` |
| automation (owner) | `.remind .reminders .schedule .task .jobs .cancel .pause .resume .motivate .briefing .birthday` |
| files | `.extract .summarize .keywords .docinfo .txt` |
| fun | `.trivia .ttt .guess .riddle .stopgame .leaderboard .score .rps .dice .coin .8ball .joke .truth .dare` |
| search | `.search .wiki .define .weather .ask` |
| chat | `.quote` (everyone) `.react .autoreact .forward .say .edit` (sudo) `.del .pin .unpin` (admin) |
| custom (sudo) | `.newcmd .rmcmd .customs .alias .trigger` |
| statistics | `.uptime` (all) `.stats .sys` (sudo) |
| sticker | `.sticker .toimg .setcmd .delcmd .listcmd` |
| marketplace | `.mphelp` |
| owner | `.whoami .mode .prefix .update .restart` |

Permission levels: **all**, **admin** (group admins; sudo and owner always pass), **sudo**, **owner**. Change one with `.perm <command> <level>`.

### Reminders and schedules (owner only)
Times are read in your `TIMEZONE`, day first (25/12).
```
.remind in 10m call mum
.remind tomorrow 8am submit assignment
.remind every day 7am drink water
.remind every mon, wed and fri 6:30pm gym
.schedule tomorrow 8am | 2348012345678 | Good morning!
.schedule every monday 9am | g:Class 300 | Weekly reminder
.task every day 6pm | stats          (runs a bot command on a schedule)
.jobs   .cancel <id>   .pause <id>   .resume <id>
```
Repeating items need at least 5 minutes between runs (protects the number). A reminder that came due while the bot was offline is still sent, with a note; a repeating one that is hours late is skipped.

### Daily features (owner only)
```
.motivate on 6:30am          .motivate add <your own line>
.briefing on 7:30am          .briefing city Minna, Nigeria
.birthday add Ada 14/03      .birthday add Tunde 2 may 1999 2348012345678 | Happy birthday Tunde!
```
`where` can be `here`, `me` (your DM), a number, or `g:<part of a group name>`.
The briefing carries the weather, today's reminders, birthdays in the next 7 days and a quote. Birthday wishes are only sent to people when you gave both a number and a wish.

### Groups
The bot must be a group admin to kick, mute, lock, delete or get the link. `.gconfig` shows what is on.
```
.welcome set Welcome {user} to {group}! Please read the rules: {rules}     ({user} {group} {count} {rules} {desc})
.goodbye on          .antilink on | all | action warn|kick|delete
.warn @ada spamming  (removed after .maxwarns warnings)       .setrules 1. Be kind
```

### Files
Reply to a PDF, Word (.docx) or text file with `.extract`, `.summarize [short|medium|long]`, `.keywords` or `.docinfo`. Everything runs on the bot. Scanned PDFs and pictures need OCR, which is not included.
Optional: a free key from console.groq.com in `GROQ_API_KEY` gives AI summaries and enables `.ask`. Without it everything else still works.

### Custom commands, aliases, triggers
```
.newcmd hello | Hi {user}, welcome to {group}!         (variables: {user} {name} {args} {group} {date} {time} {count})
.alias add w weather Minna                              (.w runs .weather Minna)
.trigger add good morning | Good morning!               (in this chat; add --all for every chat; exact: / starts: / regex: kinds)
```

### Quote cards
Reply to a message with `.quote` (or `.quote light`). The font ships in `assets/fonts` (DejaVu, free licence), so cards look the same on any host.

### Permissions
`.addsudo` (reply, @mention or number), `.ban`, `.perm ping sudo` to change who can run a command, `.disable <command>`. Owner-only commands can never be opened up, and the menu/help can never be disabled.

## Adding commands
Drop a file in `plugins/`. The menu and `.help` are built from this metadata:
```js
module.exports = [{
  commands: ['hello', 'hi'],                 // first = name, the rest = aliases
  description: 'Say hi', category: 'fun',
  permission: 'all',                         // all | sudo | owner
  usage: '{p}hello [name]', examples: ['{p}hello', '{p}hello Ada'],   // {p} = the prefix
  group: true, private: true,                // where it works
  run: async (sock, m, args) => { await m.reply('Hi ' + (m.pushName || '')); },
}];
```

## Tests
`npm test` (offline): the original suite, the time parser, and the phase 1 and phase 2 suites (command system, security, automation, groups, utilities, files, fun, search, chat tools, custom commands).
