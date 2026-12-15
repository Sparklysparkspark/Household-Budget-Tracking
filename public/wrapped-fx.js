// Little animated scenes behind the Wrapped cards: milk filling the card, bananas raining, a car on the road...
// Each returns HTML for a layer that sits behind the card's text. `bottom: true` scenes live in the lower part of
// the card, so the card's text moves up to make room. Nothing here carries meaning the text doesn't already say:
// with reduced motion the raining kind is hidden and the rest stand still in their finished state.

// the same "random" layout every time a card is shown
function rng(seed) {
  let a = [...String(seed)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7);
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pick = (r, xs) => xs[Math.floor(r() * xs.length)];
const span = (cls, style, text = '') => `<span class="${cls}" style="${style}">${text}</span>`;

// things falling from the top, all over the card
function rain(id, emojis, n = 16, { size = [26, 44], speed = [4, 7] } = {}) {
  const r = rng(id);
  return { cls: 'fx-rain', html: Array.from({ length: n }, () => span('fx-drop', `left:${(r() * 92).toFixed(1)}%;font-size:${Math.round(size[0] + r() * (size[1] - size[0]))}px;animation-duration:${(speed[0] + r() * (speed[1] - speed[0])).toFixed(2)}s;animation-delay:${(r() * 4).toFixed(2)}s;--spin:${Math.round(r() * 540 - 270)}deg`, pick(r, emojis))).join('') };
}
// things floating up from the bottom
function rise(id, emojis, n = 12) {
  const r = rng(id);
  return { cls: 'fx-rain', html: Array.from({ length: n }, () => span('fx-up', `left:${(r() * 90).toFixed(1)}%;font-size:${Math.round(22 + r() * 22)}px;animation-duration:${(5 + r() * 4).toFixed(2)}s;animation-delay:${(r() * 5).toFixed(2)}s;--sway:${Math.round(r() * 60 - 30)}px`, pick(r, emojis))).join('') };
}
const CONFETTI = ['#f472b6', '#facc15', '#4ade80', '#60a5fa', '#fb923c', '#c084fc', '#ffffff'];
function confetti(id, n = 40) {
  const r = rng(id);
  return { cls: 'fx-rain', html: Array.from({ length: n }, () => span('fx-drop fx-bit', `left:${(r() * 98).toFixed(1)}%;background:${pick(r, CONFETTI)};width:${Math.round(6 + r() * 6)}px;height:${Math.round(10 + r() * 8)}px;animation-duration:${(3 + r() * 3).toFixed(2)}s;animation-delay:${(r() * 3).toFixed(2)}s;--spin:${Math.round(r() * 720 - 360)}deg`)).join('') };
}
// a pile that builds up from the bottom: columns × rows, dropping in one after another
function stack(emoji, cols, rows, size = 34) {
  let html = '', k = 0;
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols - (y % 2 && cols > 1 ? 1 : 0); x++) {
    const offset = (x - (cols - (y % 2 && cols > 1 ? 2 : 1)) / 2) * size * 1.05; // odd rows sit between the ones below
    html += span('fx-pile', `left:calc(50% + ${offset.toFixed(0)}px - ${size / 2}px);bottom:${18 + y * size * 0.92}px;font-size:${size}px;animation-delay:${(0.4 + k++ * 0.09).toFixed(2)}s`, emoji);
  }
  return { cls: 'fx-bottom', bottom: true, html };
}

// a picture for a grocery item, for the record label on "your song of the year"
const ITEM_EMOJI = [[/banana/i, '🍌'], [/milk/i, '🥛'], [/cucumber|cuke/i, '🥒'], [/egg/i, '🥚'], [/tomato/i, '🍅'], [/potato/i, '🥔'], [/pepper/i, '🫑'],
  [/apple/i, '🍎'], [/orange|clementine|mandarin/i, '🍊'], [/grape/i, '🍇'], [/berr/i, '🫐'], [/lemon|lime/i, '🍋'], [/carrot/i, '🥕'], [/onion|garlic/i, '🧄'],
  [/corn/i, '🌽'], [/broccoli|brocc/i, '🥦'], [/mushroom|bella/i, '🍄'], [/avocado/i, '🥑'], [/bread|bagel|baguet|naan|bun/i, '🍞'], [/cheese|cheddar|brie|feta|mozz|gouda/i, '🧀'],
  [/butter/i, '🧈'], [/chicken|thigh|drumstick|breast/i, '🍗'], [/beef|steak|loin|rib/i, '🥩'], [/fish|salmon|snapper/i, '🐟'], [/rice/i, '🍚'], [/pasta|spaghetti|penne|fusilli/i, '🍝'],
  [/cilantro|parsley|herb|basil|dill|mint/i, '🌿'], [/tea/i, '🍵'], [/chocolate|toblerone/i, '🍫'], [/cookie|shortbr/i, '🍪']];
export const emojiFor = (name) => (ITEM_EMOJI.find(([re]) => re.test(name || '')) || [null, '🎵'])[1];

export function scene(s) {
  switch (s.id) {
    case 'intro': case 'summary': return confetti(s.id);
    case 'persona': return rise(s.id, ['✨', '⭐', '💫'], 14);
    case 'total': case 'made': return rain(s.id, ['💵', '💸', '🪙'], 18);
    case 'taps': return { cls: 'fx-bottom', bottom: true, html: `<span class="fx-tap">💳</span>${[0, 1, 2].map((i) => `<span class="fx-ring" style="animation-delay:${i * 0.6}s"></span>`).join('')}` };
    case 'topShop': return { cls: 'fx-bottom', bottom: true, html: '<span class="fx-trophy">🏆</span>' };
    case 'costco': case 'groceryIntro': return { cls: 'fx-bottom', bottom: true, html: '<div class="fx-floor"></div><span class="fx-cart">🛒</span>' };
    case 'coffee': return { cls: 'fx-bottom', bottom: true, html: `<span class="fx-cup">🍵</span>${[0, 1, 2].map((i) => `<span class="fx-steam" style="left:calc(50% + ${(i - 1) * 16}px);animation-delay:${i * 0.7}s"></span>`).join('')}` };
    case 'amazon': return stack('📦', 5, 4, 38);
    case 'cans': return stack('🥫', 6, 5, 32);
    case 'butter': return stack('🧈', 4, 3, 36);
    case 'eggs': return stack('🥚', 7, 3, 32);
    case 'streaming': return { cls: 'fx-bottom', bottom: true, html: `<div class="fx-eq">${Array.from({ length: 18 }, (_, i) => `<i style="animation-delay:${(-(i * 0.37) % 1.1).toFixed(2)}s;animation-duration:${(0.7 + (i % 5) * 0.12).toFixed(2)}s"></i>`).join('')}</div>` };
    case 'topItem': return { cls: 'fx-bottom', bottom: true, html: `<div class="fx-vinyl"><span>${emojiFor(s.title)}</span></div><div class="fx-notes">${rise(s.id, ['🎵', '🎶'], 6).html}</div>` };
    case 'gas': return { cls: 'fx-bottom', bottom: true, html: '<div class="fx-road"><i></i></div><span class="fx-car">🚗</span><span class="fx-pump">⛽</span>' };
    case 'flights': return { cls: 'fx-rain', html: '<span class="fx-plane">✈️</span><span class="fx-cloud" style="top:22%;animation-duration:14s">☁️</span><span class="fx-cloud" style="top:70%;animation-duration:19s;animation-delay:-6s">☁️</span>' };
    case 'giving': return rise(s.id, ['❤️', '💛', '💚', '💜'], 14);
    case 'debt': return rise(s.id, ['🎈'], 9);
    case 'saved': return { cls: 'fx-bottom', bottom: true, html: `<span class="fx-pig">🐷</span>${[0, 1, 2, 3].map((i) => `<span class="fx-coin" style="animation-delay:${(i * 0.55).toFixed(2)}s">🪙</span>`).join('')}` };
    case 'milk': return { cls: 'fx-bottom', bottom: true, html: '<div class="fx-milk"><svg viewBox="0 0 400 24" preserveAspectRatio="none" aria-hidden="true"><path d="M0 12 Q50 0 100 12 T200 12 T300 12 T400 12 V24 H0 Z"/></svg><span class="fx-glass">🥛</span></div>' };
    case 'cucumber': {
      const n = 8;
      return { cls: 'fx-bottom', bottom: true, html: `<div class="fx-cukes">${Array.from({ length: n }, (_, i) => `<span style="animation-delay:${(0.3 + i * 0.18).toFixed(2)}s">🥒</span>`).join('')}</div><div class="fx-tape"><b>${s.value != null ? `${(Math.round(s.value * 10) / 10).toLocaleString('en-CA')} m` : ''}</b></div>` };
    }
    case 'banana': return rain(s.id, ['🍌'], 20, { size: [30, 50] });
    case 'produce': return rain(s.id, ['🍊', '🫑', '🌿', '🧄', '🍗'], 18);
    case 'cheese': return rain(s.id, ['🧀'], 12, { speed: [6, 9] });
    case 'kinds': return rain(s.id, ['🥦', '🥩', '🍝', '🍪', '🥛'], 14);
    case 'yoySpend': case 'yoyIncome': return rise(s.id, s.value != null && /less/.test(s.unit || '') ? ['📉'] : ['📈'], 8);
    case 'yoyFood': case 'allFood': return rain(s.id, ['🥛', '🥒', '🥚', '🍌'], 14);
    case 'allIncome': case 'allSpend': return rise(s.id, ['🗓️', '✨'], 10);
    case 'newFav': return rise(s.id, [emojiFor(s.title), '✨', '💕'], 14);
    case 'breakup': return rise(s.id, ['💔'], 10);
    case 'nospend': return calendar(s);
    default: return null;
  }
}

// the year as a grid of days, the no-spend ones lit up one after another
function calendar(s) {
  const c = s.calendar;
  if (!c) return null;
  const startDay = new Date(`${c.start}T12:00:00Z`).getUTCDay();
  const cells = ' '.repeat(startDay) + c.days;
  const weeks = Math.ceil(cells.length / 7);
  let html = '';
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === ' ') { html += '<i class="pad"></i>'; continue; }
    const w = Math.floor(i / 7);
    html += cells[i] === '1' ? `<i class="on" style="animation-delay:${(0.3 + (w / weeks) * 2.2).toFixed(2)}s"></i>` : '<i></i>';
  }
  return { cls: 'fx-bottom', bottom: true, html: `<div class="fx-cal" style="grid-template-columns:repeat(${weeks},1fr)" title="Each square is a day; lit ones had no spending">${html}</div>` };
}
