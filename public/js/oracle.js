/* Sorcery — Drunken Oracle */

import { getCurrentCocktail, getCurrentMood } from './divination.js';
import { esc } from './helpers.js';

// In-character error messages the server may return (see src/worker.js).
// If the server sends one of these, we pass it through to the user as-is.
const KNOWN_ORACLE_ERRORS = new Set([
  "The oracle is confused.",
  "The oracle's chamber is empty.",
  "The oracle has passed out.",
  "The oracle was silent — perhaps a sign.",
  "The oracle sleeps. He will stir again at the witching hour (00:00 UTC).",
  "Invalid cocktail payload.",
  "The oracle does not know that drink.",
  "The oracle needs a moment. Try again shortly.",
  "The oracle dozed off mid-sentence."
]);

// Give up a little after the server's own inference timeout.
const ORACLE_TIMEOUT_MS = 20000;

const ORACLE_PHRASES = [
  'the oracle stirs…',
  'he finds his cup half-empty…',
  'he is thinking, possibly…',
  'he remembers something, or almost does…'
];

let oraclePhraseInterval = null;
let oraclePhraseIndex = 0;
// Bumped on every summon and reset, so a slow answer for a previous drink
// never lands on the one now showing.
let oracleRequest = 0;
let oracleController = null;

function startOraclePhraseCycle() {
  stopOraclePhraseCycle();
  const el = document.getElementById('oracle-loading-phrase');
  oraclePhraseIndex = 0;
  el.textContent = ORACLE_PHRASES[0];
  oraclePhraseInterval = setInterval(() => {
    oraclePhraseIndex = (oraclePhraseIndex + 1) % ORACLE_PHRASES.length;
    el.textContent = ORACLE_PHRASES[oraclePhraseIndex];
  }, 2400);
}

function stopOraclePhraseCycle() {
  clearInterval(oraclePhraseInterval);
  oraclePhraseInterval = null;
}

export function resetOracle() {
  oracleRequest++;
  oracleController?.abort();
  oracleController = null;
  stopOraclePhraseCycle();
  const btn = document.getElementById('oracle-btn');
  btn.style.display = '';
  btn.disabled = false;
  document.getElementById('oracle-loading').classList.remove('active');
  document.getElementById('oracle-panel').classList.remove('active');
  document.getElementById('oracle-panel').textContent = '';
  document.getElementById('oracle-error').classList.remove('active');
  document.getElementById('oracle-error').textContent = '';
}

export async function summonOracle() {
  const cocktail = getCurrentCocktail();
  if (!cocktail) return;

  const requestId = ++oracleRequest;
  const controller = new AbortController();
  oracleController = controller;
  const timer = setTimeout(() => controller.abort(), ORACLE_TIMEOUT_MS);

  const btn = document.getElementById('oracle-btn');
  btn.style.display = 'none';
  const loading = document.getElementById('oracle-loading');
  loading.classList.add('active');
  startOraclePhraseCycle();

  try {
    const resp = await fetch('/api/drunken-oracle', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: cocktail.id, mood: getCurrentMood() || undefined }),
      signal: controller.signal
    });

    // Guard: verify we actually got JSON back, not an HTML error page
    const contentType = resp.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      throw new Error('non-json-response');
    }

    const data = await resp.json();
    if (!resp.ok) {
      // Server returned a known in-character error — use it directly
      throw new Error(data.error || 'server-error');
    }
    if (typeof data.utterance !== 'string' || !data.utterance) {
      throw new Error('server-error');
    }
    if (requestId !== oracleRequest) return;

    const panel = document.getElementById('oracle-panel');
    panel.innerHTML = '<span class="oracle-quote-open" aria-hidden="true">“</span>'
        + esc(data.utterance)
        + '<span class="oracle-quote-close" aria-hidden="true">”</span>';
    panel.classList.add('active');
  } catch (err) {
    if (requestId !== oracleRequest) return;
    // NEVER expose raw JS error messages to the user.
    let msg;
    const m = err.message;
    if (err.name === 'AbortError') {
      msg = "The oracle dozed off mid-sentence.";
    } else if (m === 'non-json-response') {
      msg = "The oracle's chamber is empty.";
    } else if (err.name === 'TypeError') {
      msg = "The oracle could not be roused.";
    } else if (KNOWN_ORACLE_ERRORS.has(m)) {
      // Server sent a known in-character error string — pass it through
      msg = m;
    } else {
      msg = "The oracle has passed out. Try again when the moons are favourable.";
    }
    const errorEl = document.getElementById('oracle-error');
    errorEl.textContent = msg;
    errorEl.classList.add('active');
  } finally {
    clearTimeout(timer);
    if (requestId === oracleRequest) {
      oracleController = null;
      stopOraclePhraseCycle();
      loading.classList.remove('active');
    }
  }
}
