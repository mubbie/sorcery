/* Sorcery — Static divination flow */

import { esc, sleep } from './helpers.js';
import { loadCocktails } from './data.js';
import { resetOracle } from './oracle.js';

let lastShownId = null;
let currentCocktail = null;
let currentMood = null;
let phraseInterval = null;
let phraseTimeout = null;
let casting = false;

const RUNES = ['🜀','🜂','🜄','🜔','🜛','🜚','🜻','🝔','♃','♄','☿','♆'];

const PHRASES = [
  'The candles gutter\u2026',
  'Reagents are summoned from shelf and shadow\u2026',
  'The sorcerer consults the spirits of bottled fire\u2026',
  'An ancient ratio reveals itself\u2026',
  'Your elixir takes shape\u2026'
];
let phraseIndex = 0;

export function getCurrentCocktail() {
  return currentCocktail;
}

// The mood the visitor chose, or null when they arrived on a drink link.
export function getCurrentMood() {
  return currentMood;
}

function prefersReducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

export const MENU_UNAVAILABLE = 'The library of a thousand nights is sealed for now. Try again in a moment.';

let castErrorTimer = null;

// #cast-error is a live region that stays in the page. Its section may only
// just have been shown, so the text goes in a moment later, once screen
// readers have caught up, to be sure it is announced.
export function showCastError(message) {
  const el = document.getElementById('cast-error');
  clearTimeout(castErrorTimer);
  castErrorTimer = null;
  el.textContent = '';
  if (message) {
    castErrorTimer = setTimeout(() => { el.textContent = message; }, 100);
  }
}

export function initRuneRing() {
  const runeRing = document.getElementById('rune-ring');
  RUNES.forEach((char, i) => {
    const span = document.createElement('span');
    span.className = 'rune';
    span.textContent = char;
    const deg = (i / 12) * 360;
    span.style.transform = `rotate(${deg}deg) translateY(-62px) rotate(-${deg}deg)`;
    runeRing.appendChild(span);
  });
}

function transitionTo(state) {
  document.querySelectorAll('.state').forEach(el =>
    el.classList.remove('active', 'state-fade-in')
  );
  const target = document.getElementById('state-' + state);
  target.classList.add('active', 'state-fade-in');
}

function startPhraseCycle() {
  stopPhraseCycle();
  const el = document.getElementById('divining-phrase');
  const runeRing = document.getElementById('rune-ring');
  phraseIndex = 0;
  el.style.opacity = '1';
  el.textContent = PHRASES[0];
  runeRing.classList.add('spinning');

  phraseInterval = setInterval(() => {
    el.style.opacity = '0';
    phraseTimeout = setTimeout(() => {
      phraseIndex = (phraseIndex + 1) % PHRASES.length;
      el.textContent = PHRASES[phraseIndex];
      el.style.opacity = '1';
    }, 400);
  }, 2600);
}

function stopPhraseCycle() {
  clearInterval(phraseInterval);
  clearTimeout(phraseTimeout);
  phraseInterval = null;
  phraseTimeout = null;
  document.getElementById('rune-ring').classList.remove('spinning');
}

function renderCocktail(c) {
  document.getElementById('r-mystical').textContent = c.mystical_name;
  document.getElementById('r-real').innerHTML =
    '&mdash; known to mortals as &ldquo;' + esc(c.real_name) + '&rdquo; &mdash;';
  document.getElementById('r-tagline').textContent = c.tagline;

  const reagentList = document.getElementById('r-reagents');
  reagentList.innerHTML = c.ingredients.map(ing =>
    '<li><span class="reagent-amount">' + esc(ing.amount) + '</span>' +
    '<span class="reagent-name">' + esc(ing.name) + '</span></li>'
  ).join('');

  const incList = document.getElementById('r-incantation');
  incList.innerHTML = c.instructions.map(step =>
    '<li>' + esc(step) + '</li>'
  ).join('');

  document.getElementById('r-glassware').textContent = c.glassware;
  document.getElementById('r-garnish').textContent = c.garnish;
  document.getElementById('r-omen').textContent = c.omen;
  document.getElementById('r-cost').textContent = c.cost_estimate;

  resetOracle();

  // Update URL to shareable link
  const url = new URL(window.location);
  url.search = '';
  url.searchParams.set('drink', c.id);
  window.history.replaceState(null, '', url);

  // Move keyboard and screen reader focus to the new drink.
  document.getElementById('r-mystical').focus();
}

export function handleDirectDrink(cocktails, drinkId) {
  const drink = cocktails.find(c => c.id === drinkId);
  if (!drink) return false;

  currentCocktail = drink;
  currentMood = null;
  lastShownId = drink.id;
  transitionTo('result');
  renderCocktail(drink);
  return true;
}

export async function handleCast() {
  const tier = document.querySelector('input[name="tier"]:checked')?.value;
  const mood = document.querySelector('input[name="mood"]:checked')?.value;
  if (!tier || !mood || casting) return;
  casting = true;
  showCastError('');

  transitionTo('divining');
  startPhraseCycle();

  try {
    // The menu usually arrives long before the ritual ends; wait for both.
    const [cocktails] = await Promise.all([loadCocktails(), sleep(3200 + Math.random() * 600)]);

    let candidates = cocktails.filter(c => c.tier === tier && c.moods.includes(mood));

    if (candidates.length === 0) {
      candidates = cocktails.filter(c => c.tier === tier);
    }
    if (lastShownId && candidates.length > 1) {
      candidates = candidates.filter(c => c.id !== lastShownId);
    }
    if (candidates.length === 0) {
      throw new Error(`no drinks for ${tier}`);
    }

    const chosen = candidates[Math.floor(Math.random() * candidates.length)];
    lastShownId = chosen.id;
    currentCocktail = chosen;
    currentMood = mood;

    stopPhraseCycle();
    transitionTo('result');
    renderCocktail(chosen);
  } catch (err) {
    console.error('Divination failed:', err);
    stopPhraseCycle();
    transitionTo('inquiry');
    showCastError(MENU_UNAVAILABLE);
    document.getElementById('cast').focus();
  } finally {
    casting = false;
  }
}

export function handleReset() {
  currentCocktail = null;
  currentMood = null;
  resetOracle();
  showCastError('');
  document.querySelectorAll('input[name="tier"]').forEach(r => r.checked = false);
  document.querySelectorAll('input[name="mood"]').forEach(r => r.checked = false);
  document.getElementById('cast').disabled = true;
  transitionTo('inquiry');
  window.history.replaceState(null, '', window.location.pathname);
  window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  document.querySelector('input[name="tier"]').focus({ preventScroll: true });
}
