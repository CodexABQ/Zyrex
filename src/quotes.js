'use strict';
/** Daily motivation lines. Written for the bot (no copyright, no network). Add your own with .motivate add. */
const BUILTIN = [
  'Start before you feel ready. Readiness is built by moving.',
  'Small steps done daily beat big plans made once.',
  'You do not need a perfect day, only a useful hour.',
  'Discipline is choosing what you want most over what you want now.',
  'A slow day forward is still a day forward.',
  'Today is a fresh page. Write something you would be proud to reread.',
  'Hard things get easier when you stop negotiating with them.',
  'Do the next right thing, then the one after that.',
  'Progress is quiet. Keep showing up and let the results get loud.',
  'Your future self is watching what you do today. Make them grateful.',
  'Comfort is a fine place to rest, but nothing grows there.',
  'Focus on one task for twenty-five minutes. Then you are already ahead.',
  'Mistakes are tuition. Pay once, learn the lesson, move on.',
  'Be the person who finishes, not the one who always almost starts.',
  'Energy follows action. Begin and the motivation will catch up.',
  'You are allowed to be a work in progress and a masterpiece at the same time.',
  'Make today so productive that tomorrow has less to carry.',
  'The best time to plant was years ago. The second best is this morning.',
  'Do not count the days. Make the days count.',
  'Consistency turns ordinary effort into extraordinary results.',
  'If it matters to you, schedule it. If it does not, let it go.',
  'Rest is part of the work. Recover, then return stronger.',
  'Every expert was once a beginner who refused to quit.',
  'Do not compare your chapter one to someone else\'s chapter twenty.',
  'Clarity comes from doing, not from thinking about doing.',
  'Be kind to yourself, then get back to work.',
  'One finished thing is worth ten perfect plans.',
  'Your habits are voting for the person you will become.',
  'Courage is not feeling ready. It is starting while afraid.',
  'The goal is not to be busy. The goal is to be effective.',
  'Say yes to what builds you, and no to what only fills time.',
  'A calm mind solves problems a rushed mind only creates.',
  'Learn something today that tomorrow-you will use.',
  'You have survived every hard day so far. Today is no different.',
  'Stay patient with the process and strict with the standards.',
  'Greet the day with a plan, and finish it with gratitude.',
  'Effort is the only thing fully in your control. Spend it well.',
  'Turn "I wish" into "I will" and then into "I did".',
  'Doubt is loud at the start and quiet at the finish. Keep going.',
  'Treat your goals like appointments you cannot cancel.',
  'Sharpen the skill nobody sees and the results everyone sees will follow.',
  'It is okay to go slow. It is not okay to stop.',
  'Gratitude turns what you have into enough.',
  'Plan the day, protect the focus, finish the list.',
  'Strong people ask for help. Smart people accept it.',
  'Break the big thing into a tiny thing and do the tiny thing now.',
  'Your pace does not matter. Your direction does.',
  'Leave today a little better than you found it.',
  'Success is mostly showing up on the days you do not feel like it.',
];

/** Picks a line that has not been used recently. `state` is { custom: [], used: [] } and is updated in place. */
function pick(state, rnd = Math.random) {
  const pool = [...BUILTIN, ...(state.custom || [])];
  state.used = (state.used || []).filter((i) => i < pool.length);
  if (state.used.length >= pool.length) state.used = [];
  const free = pool.map((_, i) => i).filter((i) => !state.used.includes(i));
  const i = free[Math.floor(rnd() * free.length)];
  state.used.push(i);
  return pool[i];
}

module.exports = { BUILTIN, pick };
