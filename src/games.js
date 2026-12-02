'use strict';
/** Chat games: trivia, tic-tac-toe, number guess, riddles. One game per chat at a time. Scores are kept per chat in database/games.json. */
const config = require('./config');
const http = require('./http');
const identity = require('./identity');
const store = require('./store');

const st = store.open('games.json', { scores: {} });
const opts = { triviaMs: 30000, riddleMs: 45000, idleMs: 10 * 60000, rnd: Math.random };
const active = new Map();

const ids = (jid) => [identity.digits(jid), identity.numberOf(jid)].filter(Boolean);
const sameUser = (a, b) => a.some((x) => b.includes(x));
const rnd = (n) => Math.floor(opts.rnd() * n);
const shuffle = (a) => { const x = [...a]; for (let i = x.length - 1; i > 0; i--) { const j = rnd(i + 1); [x[i], x[j]] = [x[j], x[i]]; } return x; };

// ───────────── scores ─────────────
function addPoints(chat, jid, name, pts, game) {
  const room = (st.data.scores[chat] ||= {});
  const key = identity.numberOf(jid) || identity.digits(jid);
  const p = (room[key] ||= { name: name || key, points: 0, wins: {} });
  p.name = name || p.name; p.points += pts; p.wins[game] = (p.wins[game] || 0) + 1;
  st.save();
  return p;
}
const top = (chat, n = 10) => Object.entries(st.data.scores[chat] || {}).map(([id, p]) => ({ id, ...p })).sort((a, b) => b.points - a.points).slice(0, n);
const scoreOf = (chat, jid) => (st.data.scores[chat] || {})[identity.numberOf(jid) || identity.digits(jid)] || null;

// ───────────── state ─────────────
function end(chat) { const g = active.get(chat); if (g && g.timer) clearTimeout(g.timer); active.delete(chat); }
function current(chat) {
  const g = active.get(chat);
  if (g && g.until && Date.now() > g.until) { end(chat); return null; }
  return g || null;
}
function begin(chat, game) {
  if (current(chat)) return false;
  active.set(chat, game);
  return true;
}
const label = (g) => ({ trivia: 'a trivia question', ttt: 'a tic-tac-toe game', guess: 'a number game', riddle: 'a riddle' }[g.type]);

// ───────────── trivia ─────────────
const CATEGORIES = { general: 9, books: 10, film: 11, music: 12, science: 17, computers: 18, math: 19, sports: 21, geography: 22, history: 23, animals: 27, vehicles: 28 };
const BANK = [
  ['What is the capital of Australia?', 'Canberra', 'Sydney', 'Melbourne', 'Perth'], ['Which is the largest planet in our solar system?', 'Jupiter', 'Saturn', 'Neptune', 'Earth'],
  ['What is the chemical symbol for gold?', 'Au', 'Ag', 'Gd', 'Go'], ['Who wrote "Things Fall Apart"?', 'Chinua Achebe', 'Wole Soyinka', 'Chimamanda Ngozi Adichie', 'Ben Okri'],
  ['How many continents are there?', '7', '5', '6', '8'], ['Which is the largest ocean?', 'Pacific', 'Atlantic', 'Indian', 'Arctic'],
  ['What is the hardest natural substance?', 'Diamond', 'Quartz', 'Steel', 'Granite'], ['In which year did Nigeria gain independence?', '1960', '1957', '1963', '1966'],
  ['What is the decimal number 5 in binary?', '101', '110', '011', '111'], ['Which planet is known as the Red Planet?', 'Mars', 'Venus', 'Mercury', 'Jupiter'],
  ['What is the longest river in Africa?', 'Nile', 'Congo', 'Niger', 'Zambezi'], ['What is the currency of Japan?', 'Yen', 'Won', 'Yuan', 'Ringgit'],
  ['What is the square root of 144?', '12', '14', '16', '11'], ['Who was the first person to walk on the Moon?', 'Neil Armstrong', 'Buzz Aldrin', 'Yuri Gagarin', 'Michael Collins'],
  ['Which gas do plants absorb from the air?', 'Carbon dioxide', 'Oxygen', 'Nitrogen', 'Helium'], ['What is the fastest land animal?', 'Cheetah', 'Lion', 'Horse', 'Leopard'],
  ['Which language has the most native speakers?', 'Mandarin Chinese', 'English', 'Spanish', 'Hindi'], ['Who painted the Mona Lisa?', 'Leonardo da Vinci', 'Michelangelo', 'Raphael', 'Pablo Picasso'],
  ['How many sides does a hexagon have?', '6', '5', '7', '8'], ['What is the smallest prime number?', '2', '1', '3', '0'],
  ['What is the capital of Nigeria?', 'Abuja', 'Lagos', 'Kano', 'Port Harcourt'], ['Which organ pumps blood around the body?', 'Heart', 'Liver', 'Lung', 'Kidney'],
  ['What does HTML stand for?', 'HyperText Markup Language', 'High Tech Modern Language', 'HyperTransfer Markup Logic', 'Home Tool Markup Language'], ['At sea level, water boils at how many degrees Celsius?', '100', '90', '110', '120'],
  ['Which planet has the most famous rings?', 'Saturn', 'Mars', 'Mercury', 'Earth'], ['Who developed the theory of relativity?', 'Albert Einstein', 'Isaac Newton', 'Nikola Tesla', 'Galileo Galilei'],
  ['On which continent is the Sahara desert?', 'Africa', 'Asia', 'Australia', 'South America'], ['What is 15% of 200?', '30', '25', '35', '20'],
  ['What is the tallest mountain above sea level?', 'Mount Everest', 'K2', 'Kilimanjaro', 'Mont Blanc'], ['How many bits are in a byte?', '8', '4', '16', '10'],
  ['Which blood type is the universal donor?', 'O negative', 'AB positive', 'A positive', 'B negative'],
];
const dec = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

async function fetchQuestion(category) {
  try {
    const cat = category && CATEGORIES[category] ? `&category=${CATEGORIES[category]}` : '';
    const j = await http.getJson(`https://opentdb.com/api.php?amount=1&type=multiple&encode=url3986${cat}`, 6000);
    const r = j && j.results && j.results[0];
    if (!r) throw new Error('empty');
    const correct = dec(r.correct_answer);
    return { q: dec(r.question), options: shuffle([correct, ...r.incorrect_answers.map(dec)]), correct, source: 'opentdb' };
  } catch {
    const row = BANK[rnd(BANK.length)];
    return { q: row[0], options: shuffle(row.slice(1)), correct: row[1], source: 'local' };
  }
}

async function startTrivia(sock, chat, category, by) {
  if (current(chat)) return { busy: current(chat) };
  const q = await fetchQuestion(category);
  const g = { type: 'trivia', q: q.q, options: q.options, answer: q.options.indexOf(q.correct), correct: q.correct, tried: new Set(), by, until: Date.now() + opts.triviaMs + 5000 };
  if (!begin(chat, g)) return { busy: current(chat) };
  g.timer = setTimeout(() => {
    if (active.get(chat) !== g) return;
    end(chat);
    sock.sendMessage(chat, { text: `Time is up. The answer was ${'ABCD'[g.answer]}) ${g.correct}.` }).catch(() => {});
  }, opts.triviaMs);
  if (g.timer.unref) g.timer.unref();
  return { game: g, source: q.source };
}
const triviaText = (g, secs) => [`${require('./style').head('TRIVIA')}`, g.q, '', ...g.options.map((o, i) => `${'ABCD'[i]}) ${o}`), '', `Send A, B, C or D. ${secs} seconds. One try each.`].join('\n');

// ───────────── tic-tac-toe ─────────────
const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
const winner = (b) => { for (const [x, y, z] of LINES) if (b[x] && b[x] === b[y] && b[x] === b[z]) return b[x]; return null; };
const full = (b) => b.every(Boolean);
function board(b) {
  const c = (i) => b[i] || String(i + 1);
  return ['```', ` ${c(0)} | ${c(1)} | ${c(2)}`, '---+---+---', ` ${c(3)} | ${c(4)} | ${c(5)}`, '---+---+---', ` ${c(6)} | ${c(7)} | ${c(8)}`, '```'].join('\n');
}
function botMove(b, me = 'O', you = 'X') {
  const free = b.map((v, i) => (v ? -1 : i)).filter((i) => i >= 0);
  const tryLine = (mark) => { for (const [x, y, z] of LINES) { const l = [x, y, z]; const vals = l.map((i) => b[i]); if (vals.filter((v) => v === mark).length === 2 && vals.includes(null)) return l[vals.indexOf(null)]; } return -1; };
  let mv = tryLine(me);
  if (mv < 0) mv = tryLine(you);
  if (mv < 0 && !b[4]) mv = 4;
  if (mv < 0) { const corners = [0, 2, 6, 8].filter((i) => !b[i]); if (corners.length) mv = corners[rnd(corners.length)]; }
  return mv >= 0 ? mv : free[rnd(free.length)];
}
function startTtt(chat, xJid, xName, opp) {
  const g = { type: 'ttt', board: Array(9).fill(null), turn: 'X', players: { X: { ids: ids(xJid), jid: xJid, name: xName }, O: opp ? { ids: opp.ids, jid: opp.jid, name: opp.name } : { bot: true, name: config.BOT_NAME } }, until: Date.now() + opts.idleMs };
  if (!begin(chat, g)) return null;
  return g;
}

// ───────────── guess the number ─────────────
function startGuess(chat, by) {
  const g = { type: 'guess', secret: 1 + rnd(100), tries: 7, by, until: Date.now() + opts.idleMs };
  return begin(chat, g) ? g : null;
}

// ───────────── riddles ─────────────
const RIDDLES = [
  ['What has keys but cannot open locks?', 'piano', ['keyboard']], ['What gets wetter the more it dries?', 'towel', []], ['What has hands but cannot clap?', 'clock', ['watch']],
  ['I speak without a mouth and hear without ears. What am I?', 'echo', []], ['What can travel around the world while staying in a corner?', 'stamp', []], ['What has a head and a tail but no body?', 'coin', []],
  ['The more of me you take, the more you leave behind. What am I?', 'footsteps', ['footstep', 'steps']], ['What has many teeth but cannot bite?', 'comb', []], ['What goes up but never comes down?', 'age', ['your age']],
  ['What can you catch but not throw?', 'cold', ['a cold']], ['What has one eye but cannot see?', 'needle', []], ['What has to be broken before you can use it?', 'egg', []],
];
const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
function startRiddle(sock, chat, by) {
  const [q, a, alts] = RIDDLES[rnd(RIDDLES.length)];
  const g = { type: 'riddle', q, answers: [a, ...alts].map(norm), shown: a, by, until: Date.now() + opts.riddleMs + 5000 };
  if (!begin(chat, g)) return null;
  g.timer = setTimeout(() => { if (active.get(chat) !== g) return; end(chat); sock.sendMessage(chat, { text: `Time is up. The answer was: ${a}.` }).catch(() => {}); }, opts.riddleMs);
  if (g.timer.unref) g.timer.unref();
  return g;
}

// ───────────── incoming messages ─────────────
const tag = (jid) => `@${identity.digits(jid)}`;
async function onMessage(sock, m) {
  const g = current(m.chat);
  if (!g || !m.text || m.text.startsWith(config.PREFIX)) return;
  const t = m.text.trim();
  const say = (text, mentions) => sock.sendMessage(m.chat, mentions ? { text, mentions } : { text });
  const me = ids(m.sender);

  if (g.type === 'trivia') {
    const mm = /^([a-d]|[1-4])$/i.exec(t);
    if (!mm) return;
    const key = me[0];
    if (g.tried.has(key)) return;
    g.tried.add(key);
    const idx = /\d/.test(mm[1]) ? +mm[1] - 1 : 'abcd'.indexOf(mm[1].toLowerCase());
    if (idx !== g.answer) return;
    end(m.chat);
    const p = addPoints(m.chat, m.sender, m.pushName, 10, 'trivia');
    return say(`${tag(m.sender)} got it! ${'ABCD'[g.answer]}) ${g.correct}\n+10 points (total ${p.points})`, [m.sender]);
  }

  if (g.type === 'ttt') {
    const mm = /^[1-9]$/.exec(t);
    if (!mm) return;
    const who = g.players[g.turn];
    if (who.bot || !sameUser(me, who.ids)) return;
    const i = +t - 1;
    if (g.board[i]) return say('That square is taken. Pick a free number.');
    g.board[i] = g.turn; g.until = Date.now() + opts.idleMs;
    return finishTttTurn(sock, m, g);
  }

  if (g.type === 'guess') {
    if (!/^\d{1,3}$/.test(t)) return;
    const n = +t;
    g.tries--; g.until = Date.now() + opts.idleMs;
    if (n === g.secret) { end(m.chat); const pts = 5 + g.tries * 2; const p = addPoints(m.chat, m.sender, m.pushName, pts, 'guess'); return say(`${tag(m.sender)} guessed it: ${g.secret}!\n+${pts} points (total ${p.points})`, [m.sender]); }
    if (g.tries <= 0) { end(m.chat); return say(`No tries left. The number was ${g.secret}.`); }
    return say(`${n < g.secret ? 'Higher' : 'Lower'}. ${g.tries} ${g.tries === 1 ? 'try' : 'tries'} left.`);
  }

  if (g.type === 'riddle') {
    const x = norm(t);
    if (!x || x.length > 40) return;
    if (!g.answers.some((a) => x === a || (a.length >= 4 && x.split(' ').includes(a)))) return;
    end(m.chat);
    const p = addPoints(m.chat, m.sender, m.pushName, 10, 'riddle');
    return say(`${tag(m.sender)} solved it: ${g.shown}!\n+10 points (total ${p.points})`, [m.sender]);
  }
}

async function finishTttTurn(sock, m, g) {
  const say = (text, mentions) => sock.sendMessage(m.chat, mentions ? { text, mentions } : { text });
  const check = async () => {
    const w = winner(g.board);
    if (w) {
      end(m.chat);
      const p = g.players[w];
      if (p.bot) { await say(`${board(g.board)}\n${config.BOT_NAME} wins this one. Try again with ${config.PREFIX}ttt`); return true; }
      const sc = addPoints(m.chat, p.jid, p.name, 20, 'ttt');
      await say(`${board(g.board)}\n${tag(p.jid)} wins!\n+20 points (total ${sc.points})`, [p.jid]); return true;
    }
    if (full(g.board)) { end(m.chat); await say(`${board(g.board)}\nIt is a draw.`); return true; }
    return false;
  };
  if (await check()) return;
  g.turn = g.turn === 'X' ? 'O' : 'X';
  if (g.players[g.turn].bot) {
    g.board[botMove(g.board, g.turn, g.turn === 'X' ? 'O' : 'X')] = g.turn;
    if (await check()) return;
    g.turn = g.turn === 'X' ? 'O' : 'X';
  }
  const next = g.players[g.turn];
  await say(`${board(g.board)}\n${next.jid ? tag(next.jid) : next.name}, you are ${g.turn}. Send a number 1-9.`, next.jid ? [next.jid] : undefined);
}

module.exports = { opts, active, current, end, begin, label, addPoints, top, scoreOf, CATEGORIES, BANK, RIDDLES, fetchQuestion, startTrivia, triviaText, startTtt, board, winner, botMove, startGuess, startRiddle, onMessage, finishTttTurn, ids, tag, shuffle };
