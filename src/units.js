'use strict';
/** Unit conversion, offline. 10 km to mi · 72 f to c · 3 cups in ml · 50 mph to km/h · 2 gb to mb */
const CATS = {
  length: { m: 1, km: 1000, cm: 0.01, mm: 0.001, um: 1e-6, mi: 1609.344, yd: 0.9144, ft: 0.3048, in: 0.0254, nmi: 1852 },
  mass: { kg: 1, g: 0.001, mg: 1e-6, t: 1000, lb: 0.45359237, oz: 0.028349523125, st: 6.35029318 },
  volume: { l: 1, ml: 0.001, m3: 1000, gal: 3.785411784, qt: 0.946352946, pt: 0.473176473, cup: 0.2365882365, floz: 0.0295735295625, tbsp: 0.01478676478125, tsp: 0.00492892159375, ukgal: 4.54609 },
  area: { m2: 1, km2: 1e6, cm2: 1e-4, ha: 1e4, acre: 4046.8564224, ft2: 0.09290304, in2: 0.00064516, yd2: 0.83612736, mi2: 2589988.110336 },
  speed: { 'm/s': 1, 'km/h': 1 / 3.6, mph: 0.44704, kn: 1852 / 3600, 'ft/s': 0.3048 },
  data: { bit: 1, byte: 8, kb: 8e3, mb: 8e6, gb: 8e9, tb: 8e12, kib: 8192, mib: 8 * 1048576, gib: 8 * 1073741824, tib: 8 * 1099511627776, kbit: 1e3, mbit: 1e6, gbit: 1e9 },
  time: { s: 1, ms: 0.001, min: 60, h: 3600, day: 86400, week: 604800, month: 2629746, year: 31556952 },
  pressure: { pa: 1, kpa: 1000, bar: 1e5, psi: 6894.757293168, atm: 101325 },
  energy: { j: 1, kj: 1000, cal: 4.184, kcal: 4184, wh: 3600, kwh: 3.6e6 },
  temperature: { c: 0, f: 0, k: 0 },
};
const ALIAS = {
  kilometer: 'km', kilometers: 'km', kilometre: 'km', kilometres: 'km', kms: 'km', meter: 'm', meters: 'm', metre: 'm', metres: 'm', centimeter: 'cm', centimeters: 'cm', centimetre: 'cm', centimetres: 'cm', millimeter: 'mm', millimeters: 'mm', micron: 'um',
  mile: 'mi', miles: 'mi', yard: 'yd', yards: 'yd', foot: 'ft', feet: 'ft', inch: 'in', inches: 'in', nauticalmile: 'nmi',
  kilogram: 'kg', kilograms: 'kg', kgs: 'kg', kilo: 'kg', kilos: 'kg', gram: 'g', grams: 'g', gm: 'g', milligram: 'mg', milligrams: 'mg', tonne: 't', tonnes: 't', ton: 't', tons: 't', pound: 'lb', pounds: 'lb', lbs: 'lb', ounce: 'oz', ounces: 'oz', stone: 'st',
  liter: 'l', liters: 'l', litre: 'l', litres: 'l', ltr: 'l', milliliter: 'ml', milliliters: 'ml', millilitre: 'ml', millilitres: 'ml', gallon: 'gal', gallons: 'gal', quart: 'qt', pint: 'pt', cups: 'cup', tablespoon: 'tbsp', tablespoons: 'tbsp', teaspoon: 'tsp', teaspoons: 'tsp', fluidounce: 'floz', 'fl oz': 'floz',
  sqm: 'm2', sqkm: 'km2', sqft: 'ft2', hectare: 'ha', hectares: 'ha', acres: 'acre',
  kph: 'km/h', kmh: 'km/h', kmph: 'km/h', mps: 'm/s', knot: 'kn', knots: 'kn', fps: 'ft/s',
  bits: 'bit', bytes: 'byte', b: 'byte', kilobyte: 'kb', kilobytes: 'kb', megabyte: 'mb', megabytes: 'mb', gigabyte: 'gb', gigabytes: 'gb', terabyte: 'tb', terabytes: 'tb',
  sec: 's', secs: 's', second: 's', seconds: 's', millisecond: 'ms', milliseconds: 'ms', mins: 'min', minute: 'min', minutes: 'min', hr: 'h', hrs: 'h', hour: 'h', hours: 'h', d: 'day', days: 'day', weeks: 'week', wk: 'week', months: 'month', years: 'year', yr: 'year', yrs: 'year',
  pascal: 'pa', psi: 'psi', joule: 'j', joules: 'j', kilojoule: 'kj', calorie: 'cal', calories: 'cal', kilocalorie: 'kcal', kilocalories: 'kcal', kilowatthour: 'kwh',
  celsius: 'c', centigrade: 'c', fahrenheit: 'f', kelvin: 'k',
};
const OWNER = {};
for (const [cat, units] of Object.entries(CATS)) for (const u of Object.keys(units)) OWNER[u] = cat;

function norm(u) {
  let x = String(u || '').trim().toLowerCase().replace(/°/g, '').replace(/²/g, '2').replace(/³/g, '3').replace(/\s+/g, ' ').replace(/\.$/, '');
  if (x.startsWith('square ')) x = `${x.slice(7)}2`;
  if (x.startsWith('sq ')) x = `${x.slice(3)}2`;
  x = x.replace(/^(\w+) per (\w+)$/, '$1/$2');
  if (ALIAS[x]) x = ALIAS[x];
  if (!OWNER[x] && x.endsWith('s') && OWNER[x.slice(0, -1)]) x = x.slice(0, -1);
  return OWNER[x] ? x : null;
}
const toC = (v, u) => (u === 'c' ? v : u === 'f' ? ((v - 32) * 5) / 9 : v - 273.15);
const fromC = (v, u) => (u === 'c' ? v : u === 'f' ? (v * 9) / 5 + 32 : v + 273.15);

function convert(value, from, to) {
  const a = norm(from), b = norm(to);
  if (!a) return { ok: false, error: `I do not know the unit "${from}".` };
  if (!b) return { ok: false, error: `I do not know the unit "${to}".` };
  if (OWNER[a] !== OWNER[b]) return { ok: false, error: `${a} is ${OWNER[a]} and ${b} is ${OWNER[b]}, so they cannot be converted.` };
  const cat = OWNER[a];
  const out = cat === 'temperature' ? fromC(toC(value, a), b) : (value * CATS[cat][a]) / CATS[cat][b];
  return { ok: true, from: a, to: b, category: cat, value: out };
}
const fmt = (x) => { if (Object.is(x, -0)) x = 0; const a = Math.abs(x); if (a !== 0 && (a >= 1e12 || a < 1e-6)) return x.toExponential(4).replace('e+', 'e'); return Number(x.toPrecision(8)).toLocaleString('en-US', { maximumFractionDigits: 8 }); };

/** "10 km to mi" -> { value: 10, from: 'km', to: 'mi' } ; "10 km" has no `to`. */
function parseQuery(text) {
  const t = String(text || '').trim().replace(/,(?=\d{3}\b)/g, '');
  const m = /^(-?\d*\.?\d+(?:e[+-]?\d+)?)\s*([^\d].*?)(?:\s+(?:to|in|into|as|->|=)\s+(.+))?$/i.exec(t);
  if (!m) return null;
  return { value: parseFloat(m[1]), from: m[2].trim(), to: m[3] ? m[3].trim() : null };
}
const COMMON = { length: ['m', 'km', 'mi', 'ft', 'in'], mass: ['kg', 'g', 'lb', 'oz'], volume: ['l', 'ml', 'gal', 'cup'], area: ['m2', 'ha', 'acre', 'ft2'], speed: ['km/h', 'mph', 'm/s'], data: ['byte', 'kb', 'mb', 'gb'], time: ['s', 'min', 'h', 'day'], pressure: ['kpa', 'bar', 'psi'], energy: ['kj', 'kcal', 'kwh'], temperature: ['c', 'f', 'k'] };

module.exports = { convert, parseQuery, norm, fmt, CATS, COMMON, OWNER };
