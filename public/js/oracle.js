/* Sorcery — Drunken Oracle */

import { getCurrentCocktail, getCurrentMood } from './divination.js';
import { esc } from './helpers.js';

// In-character error messages the server may return (ERRORS in src/oracle.js).
// If the server sends one of these, we pass it through to the user as-is.
const KNOWN_ORACLE_ERRORS = new Set([
  "The oracle is confused.",
  "The oracle's chamber is empty.",
  "The oracle has passed out.",
  "The oracle was silent — perhaps a sign.",
  "The oracle sleeps. He will stir again at the witching hour (00:00 UTC).",
  "Invalid cocktail payload.",
  "The oracle does not know that drink.",
  "The oracle will not read all that.",
  "The oracle needs a moment. Try again shortly.",
  "The oracle dozed off mid-sentence.",
  "The oracle only speaks to his own patrons.",
  "The oracle only answers petitions.",
  "The oracle reads only JSON."
]);

// Errors that asking again will not fix. After any other error the button
// comes back so the visitor can try again.
const FINAL_ORACLE_ERRORS = new Set([
  "The oracle is confused.",
  "The oracle sleeps. He will stir again at the witching hour (00:00 UTC).",
  "Invalid cocktail payload.",
  "The oracle does not know that drink.",
  "The oracle will not read all that.",
  "The oracle only speaks to his own patrons.",
  "The oracle only answers petitions.",
  "The oracle reads only JSON."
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
  showOracleError('');
}

// The panel and error box are live regions that stay in the page; only their
// text changes, so screen readers announce it.
function showOracleError(message) {
  const el = document.getElementById('oracle-error');
  el.textContent = message;
  el.classList.toggle('active', !!message);
}

export async function summonOracle() {
  const cocktail = getCurrentCocktail();
  if (!cocktail) return;

  const requestId = ++oracleRequest;
  const controller = new AbortController();
  oracleController = controller;
  const timer = setTimeout(() => controller.abort(), ORACLE_TIMEOUT_MS);

  const btn = document.getElementById('oracle-btn');
  showOracleError('');
  // The button disappears while the oracle answers; keep keyboard focus next
  // to where it was instead of letting it fall back to the page.
  if (document.activeElement === btn) {
    document.getElementById('oracle-label').focus({ preventScroll: true });
  }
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
    showOracleError(msg);
    if (!FINAL_ORACLE_ERRORS.has(msg)) {
      btn.style.display = '';
    }
  } finally {
    clearTimeout(timer);
    if (requestId === oracleRequest) {
      oracleController = null;
      stopOraclePhraseCycle();
      loading.classList.remove('active');
    }
  }
}
