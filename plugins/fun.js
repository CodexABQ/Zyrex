'use strict';
/** Games and fun: trivia, tic-tac-toe, number guess, riddles, dice, jokes. Engine and scores: src/games.js */
const crypto = require('crypto');
const config = require('../src/config');
const S = require('../src/style');
const games = require('../src/games');
const groups = require('../src/groups');
const { resolveUser } = require('../src/targets');

const P = () => config.PREFIX;
const cmd = (def) => ({ category: 'fun', permission: 'all', group: true, private: true, ...def });
const pick = (a) => a[crypto.randomInt(a.length)];
const rawArgs = (m, args) => { const t = String(m.text || ''); return t.trim() ? t.replace(/^\s*\S+[ \t]*/, '').trim() : (args || []).join(' ').trim(); };
const busy = (m, g) => m.reply(`There is already ${games.label(g)} going on here. Finish it, or an admin can send ${P()}stopgame.`);

const JOKES = [
  "Why don't scientists trust atoms? Because they make up everything.", "I told my computer I needed a break, and it said: no problem, I'll go to sleep.", 'Why did the scarecrow win an award? He was outstanding in his field.',
  'What do you call fake spaghetti? An impasta.', 'Why do programmers prefer dark mode? Because light attracts bugs.', "I'm reading a book about anti-gravity. It's impossible to put down.",
  'Why did the math book look sad? It had too many problems.', 'What do you call a bear with no teeth? A gummy bear.', "Why can't your nose be 12 inches long? Because then it would be a foot.",
  'Why did the bicycle fall over? It was two tired.', "What is a computer's favourite snack? Microchips.", 'How does a penguin build its house? Igloos it together.',
  "Why was the JavaScript developer sad? Because he didn't Node how to Express himself.", 'What did one wall say to the other? I will meet you at the corner.', 'Why did the student eat his homework? The teacher said it was a piece of cake.',
  'What do you call a sleeping bull? A bulldozer.', "Why don't skeletons fight each other? They don't have the guts.", 'What did the ocean say to the beach? Nothing, it just waved.',
  'How do you organise a space party? You planet.', 'Why did the phone wear glasses? It lost all its contacts.',
];
const BALL = ['It is certain.', 'Without a doubt.', 'Yes, definitely.', 'You may rely on it.', 'As I see it, yes.', 'Most likely.', 'Signs point to yes.', 'Reply hazy, try again.', 'Ask again later.', 'Better not tell you now.', 'Cannot predict now.', 'Concentrate and ask again.', "Don't count on it.", 'My reply is no.', 'My sources say no.', 'Outlook not so good.', 'Very doubtful.'];
const TRUTH = ['What is the most embarrassing thing that has happened to you at school?', 'What is a skill you wish you had?', 'What is the last thing you searched for on your phone?', 'What is your biggest fear?', 'Who in this chat do you talk to the most?', 'What is the silliest thing you have ever cried about?', 'What is the best gift you ever received?', 'What habit do you wish you could break?', 'What is something you pretended to like but really did not?', 'What was your most awkward moment this year?', 'If you could swap lives with anyone for a day, who would it be?', 'What is a secret talent you have?'];
const DARE = ['Send a voice note singing the first line of any song.', 'Type your next three messages with your eyes closed.', 'Say the alphabet backwards in a voice note.', 'Change your status to "I love Mondays" for one hour.', 'Send a voice note telling a joke with a serious voice.', 'Write a two-line poem about the last thing you ate.', 'Do 10 push-ups and send a message when you are done.', 'Send the 5th photo in your gallery (only if you are okay with that).', 'Talk only in questions for the next 5 minutes.', 'Describe your day like a movie trailer in a voice note.', 'Send a message to the group using only emojis you pick at random... then explain what it means.', 'Say something nice about every person who replies to this.'];

async function canStop(sock, m, g) {
  if (m.sudo) return true;
  await groups.prime(sock, m);
  if (m.admin) return true;
  const me = games.ids(m.sender);
  const starter = g.type === 'ttt' ? g.players.X.ids : g.by ? games.ids(g.by) : [];
  return me.some((x) => starter.includes(x));
}

module.exports = [
  { hook: async (sock, m) => { await games.onMessage(sock, m); } },

  cmd({
    commands: ['trivia', 'quiz'], description: 'A trivia question: first correct answer wins points',
    usage: '{p}trivia [category | list]', examples: ['{p}trivia', '{p}trivia science', '{p}trivia list'],
    run: async (sock, m, args) => {
      const c = (args[0] || '').toLowerCase();
      if (c === 'list') return m.reply(`Categories: ${Object.keys(games.CATEGORIES).join(', ')}\nExample: ${P()}trivia science`);
      if (c && !games.CATEGORIES[c]) return m.reply(`I do not know the category "${c}". ${P()}trivia list shows them.`);
      const r = await games.startTrivia(sock, m.chat, c || null, m.sender);
      if (r.busy) return busy(m, r.busy);
      await sock.sendMessage(m.chat, { text: games.triviaText(r.game, Math.round(games.opts.triviaMs / 1000)) });
    },
  }),

  cmd({
    commands: ['ttt', 'tictactoe'], description: 'Tic-tac-toe against the bot or another member',
    usage: '{p}ttt [@user | reply]', examples: ['{p}ttt', '{p}ttt @Ada'],
    run: async (sock, m, args) => {
      const cur = games.current(m.chat);
      if (cur) return busy(m, cur);
      let opp = null;
      if (m.isGroup) {
        const u = await resolveUser(sock, m, args);
        if (u && !games.ids(u.jid).some((x) => games.ids(m.sender).includes(x)) && !games.ids(u.jid).some((x) => games.ids(sock.user.id).includes(x))) opp = { ids: [u.id, ...games.ids(u.jid)], jid: u.jid, name: u.number ? `+${u.number}` : 'player 2' };
      }
      const g = games.startTtt(m.chat, m.sender, m.pushName || 'player 1', opp);
      if (!g) return busy(m, games.current(m.chat));
      const text = `${S.head('TIC-TAC-TOE')}\n${games.board(g.board)}\n${m.isGroup ? games.tag(m.sender) : 'You'} are X${opp ? ` and ${games.tag(opp.jid)} is O` : `, I am O`}. ${opp ? 'X' : 'You'} go first: send a number 1-9.`;
      await sock.sendMessage(m.chat, m.isGroup ? { text, mentions: [m.sender, ...(opp ? [opp.jid] : [])] } : { text });
    },
  }),

  cmd({
    commands: ['guess', 'numbergame'], description: 'Guess my number from 1 to 100 in 7 tries',
    usage: '{p}guess', examples: ['{p}guess'],
    run: async (sock, m) => {
      const g = games.startGuess(m.chat, m.sender);
      if (!g) return busy(m, games.current(m.chat));
      await m.reply(`${S.head('GUESS THE NUMBER')}\nI am thinking of a number from 1 to 100. You have 7 tries. Send your guesses as plain numbers.`);
    },
  }),

  cmd({
    commands: ['riddle'], description: 'A riddle: first correct answer wins', usage: '{p}riddle', examples: ['{p}riddle'],
    run: async (sock, m) => {
      const g = games.startRiddle(sock, m.chat, m.sender);
      if (!g) return busy(m, games.current(m.chat));
      await sock.sendMessage(m.chat, { text: `${S.head('RIDDLE')}\n${g.q}\n\nSend your answer. ${Math.round(games.opts.riddleMs / 1000)} seconds.` });
    },
  }),

  cmd({
    commands: ['stopgame', 'endgame'], description: 'Stop the game running in this chat', usage: '{p}stopgame', examples: ['{p}stopgame'],
    run: async (sock, m) => {
      const g = games.current(m.chat);
      if (!g) return m.reply('There is no game running here.');
      if (!(await canStop(sock, m, g))) return m.reply('Only whoever started it, or an admin, can stop the game.');
      const answer = g.type === 'trivia' ? ` The answer was ${g.correct}.` : g.type === 'guess' ? ` The number was ${g.secret}.` : g.type === 'riddle' ? ` The answer was ${g.shown}.` : '';
      games.end(m.chat);
      await m.reply(`Game stopped.${answer}`);
    },
  }),

  cmd({
    commands: ['leaderboard', 'top', 'scores'], description: 'Game points in this chat', usage: '{p}leaderboard', examples: ['{p}leaderboard'],
    run: async (sock, m) => {
      const t = games.top(m.chat, 10);
      if (!t.length) return m.reply(`Nobody has points yet. Try ${P()}trivia`);
      await m.reply([S.head('LEADERBOARD'), ...t.map((p, i) => `${i + 1}. ${p.name}  ${p.points} pts`)].join('\n'));
    },
  }),
  cmd({
    commands: ['score', 'mypoints'], description: 'Your game points in this chat', usage: '{p}score', examples: ['{p}score'],
    run: async (sock, m) => {
      const p = games.scoreOf(m.chat, m.sender);
      await m.reply(p ? `${p.name}: ${p.points} points\n${Object.entries(p.wins).map(([g, n]) => `${g}: ${n} win${n === 1 ? '' : 's'}`).join('\n')}` : `You have no points here yet. Try ${P()}trivia`);
    },
  }),

  cmd({
    commands: ['rps'], description: 'Rock paper scissors against the bot', usage: '{p}rps <rock|paper|scissors>', examples: ['{p}rps rock'],
    run: async (sock, m, args) => {
      const map = { rock: 'rock', r: 'rock', paper: 'paper', p: 'paper', scissors: 'scissors', scissor: 'scissors', s: 'scissors' };
      const you = map[(args[0] || '').toLowerCase()];
      if (!you) return m.reply(`Usage: ${P()}rps rock | paper | scissors`);
      const me = pick(['rock', 'paper', 'scissors']);
      const beats = { rock: 'scissors', paper: 'rock', scissors: 'paper' };
      await m.reply(`You: ${you}\nMe: ${me}\n${you === me ? 'A draw.' : beats[you] === me ? 'You win!' : 'I win!'}`);
    },
  }),
  cmd({
    commands: ['dice', 'roll'], description: 'Roll dice (NdM, like 2d6)', usage: '{p}dice [NdM]', examples: ['{p}dice', '{p}dice 2d6', '{p}dice 1d20'],
    run: async (sock, m, args) => {
      const mm = /^(\d{1,2})?d(\d{1,4})$/i.exec(args[0] || '1d6');
      if (!mm) return m.reply(`Usage: ${P()}dice 2d6   (2 dice with 6 sides)`);
      const n = Math.min(20, Math.max(1, +(mm[1] || 1))), sides = +mm[2];
      if (sides < 2) return m.reply('A die needs at least 2 sides.');
      const rolls = Array.from({ length: n }, () => 1 + crypto.randomInt(sides));
      await m.reply(`${n}d${sides}: ${rolls.join(' + ')}${n > 1 ? ` = ${rolls.reduce((a, b) => a + b, 0)}` : ''}`);
    },
  }),
  cmd({ commands: ['coin', 'flip'], description: 'Flip a coin', usage: '{p}coin', examples: ['{p}coin'], run: async (sock, m) => { await m.reply(pick(['Heads', 'Tails'])); } }),
  cmd({
    commands: ['8ball', 'ask8'], description: 'Ask the magic 8-ball a yes/no question', usage: '{p}8ball <question>', examples: ['{p}8ball Will I pass my exam?'],
    run: async (sock, m, args) => { if (!args.length) return m.reply(`Ask a question: ${P()}8ball Will I pass my exam?`); await m.reply(pick(BALL)); },
  }),
  cmd({ commands: ['joke'], description: 'A clean joke', usage: '{p}joke', examples: ['{p}joke'], run: async (sock, m) => { await m.reply(pick(JOKES)); } }),
  cmd({ commands: ['truth'], description: 'A truth question for the group', usage: '{p}truth', examples: ['{p}truth'], run: async (sock, m) => { await m.reply(`Truth: ${pick(TRUTH)}`); } }),
  cmd({ commands: ['dare'], description: 'A harmless dare', usage: '{p}dare', examples: ['{p}dare'], run: async (sock, m) => { await m.reply(`Dare: ${pick(DARE)}`); } }),
];
void rawArgs;
