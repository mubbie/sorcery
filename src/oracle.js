// The Drunken Oracle: POST /api/drunken-oracle

import tavern from "../public/data/tavern.json" with { type: "json" };
import merchant from "../public/data/merchant.json" with { type: "json" };
import alchemist from "../public/data/alchemist.json" with { type: "json" };
import archmage from "../public/data/archmage.json" with { type: "json" };
import { PAGE_HEADERS } from "./headers.js";

const ORACLE_MODEL = "@cf/meta/llama-3.1-8b-instruct";

// The oracle only ever talks about drinks from the menu. Prompts are built from
// this data, never from text the client sends.
const DRINKS = [...tavern, ...merchant, ...alchemist, ...archmage];
const DRINKS_BY_ID = new Map(DRINKS.map(drink => [drink.id, drink]));
const DRINKS_BY_NAME = new Map(DRINKS.map(drink => [drink.mystical_name + "\n" + drink.real_name, drink]));
const MOODS = new Set(["brooding", "celebratory", "contemplative", "amorous", "courageous", "weary"]);

export const MAX_BODY_BYTES = 4096;
export const ORACLE_TIMEOUT_MS = 15000;
export const MAX_UTTERANCE_CHARS = 400;
// Each drink and mood pair keeps a few remarks in the edge cache, so popular
// drinks do not cost an inference call on every click.
export const CACHE_VARIANTS = 3;
export const CACHE_TTL_SECONDS = 86400;
const CACHE_NAME = "oracle-v1";

export const ERRORS = {
  confused: "The oracle is confused.",
  empty: "The oracle's chamber is empty.",
  passedOut: "The oracle has passed out.",
  silent: "The oracle was silent — perhaps a sign.",
  sleeps: "The oracle sleeps. He will stir again at the witching hour (00:00 UTC).",
  invalid: "Invalid cocktail payload.",
  unknown: "The oracle does not know that drink.",
  tooLarge: "The oracle will not read all that.",
  busy: "The oracle needs a moment. Try again shortly.",
  dozed: "The oracle dozed off mid-sentence.",
  forbidden: "The oracle only speaks to his own patrons.",
  method: "The oracle only answers petitions.",
  mediaType: "The oracle reads only JSON."
};

const API_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "strict-transport-security": PAGE_HEADERS["strict-transport-security"]
};

// Answers POST /api/drunken-oracle with { utterance } or { error }.
export async function handleOracle(request, env, ctx) {
  try {
    if (!isSameOrigin(request)) {
      return json({ error: ERRORS.forbidden }, 403);
    }

    const contentType = request.headers.get("content-type") || "";
    if (!/^application\/json\s*(;|$)/i.test(contentType)) {
      return json({ error: ERRORS.mediaType }, 415);
    }

    if (!env.AI) {
      return json({ error: ERRORS.empty }, 500);
    }

    let text;
    try {
      text = await readBody(request, MAX_BODY_BYTES);
    } catch (err) {
      if (err instanceof BodyTooLarge) return json({ error: ERRORS.tooLarge }, 413);
      throw err;
    }

    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return json({ error: ERRORS.confused }, 400);
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json({ error: ERRORS.invalid }, 400);
    }

    const drink = findDrink(body);
    if (drink === undefined) {
      return json({ error: ERRORS.invalid }, 400);
    }
    if (drink === null) {
      return json({ error: ERRORS.unknown }, 400);
    }

    // Only the moods a drink is listed under are used, which keeps the cache
    // to 130 drink and mood pairs. The page only offers drinks for the chosen
    // mood, so another valid mood falls back to the drink's first one.
    let mood = drink.moods[0];
    if (body.mood !== undefined && body.mood !== null && body.mood !== "") {
      if (typeof body.mood !== "string" || !MOODS.has(body.mood)) {
        return json({ error: ERRORS.invalid }, 400);
      }
      if (drink.moods.includes(body.mood)) mood = body.mood;
    }

    const slot = Math.floor(Math.random() * CACHE_VARIANTS);
    // The Cache API only stores URLs on the zone the Worker runs on, so the key
    // lives under this site's own origin.
    const cacheKey = new Request(new URL(`/__oracle-cache/v1/${drink.id}/${mood}/${slot}`, request.url));
    const cache = await openCache();
    const cached = await readCached(cache, cacheKey);
    if (cached) {
      return json(cached);
    }

    if (env.ORACLE_LIMITER) {
      const key = rateLimitKey(request.headers.get("cf-connecting-ip"));
      const { success } = await env.ORACLE_LIMITER.limit({ key });
      if (!success) {
        return json({ error: ERRORS.busy }, 429, { "retry-after": "60" });
      }
    }

    // A cap on uncached calls from everyone together, against many addresses
    // at once.
    if (env.ORACLE_BURST_LIMITER) {
      const { success } = await env.ORACLE_BURST_LIMITER.limit({ key: "all" });
      if (!success) {
        return json({ error: ERRORS.busy }, 429, { "retry-after": "60" });
      }
    }

    let result;
    try {
      result = await withTimeout(env.AI.run(ORACLE_MODEL, {
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: userPrompt(drink, mood) }
        ],
        max_tokens: 90,
        temperature: 0.85
      }), ORACLE_TIMEOUT_MS);
    } catch (err) {
      if (err instanceof OracleTimeout) {
        console.error("handleOracle: inference timed out");
        return json({ error: ERRORS.dozed }, 504);
      }
      if (/\b4006\b|daily free allocation/i.test(String(err?.message))) {
        console.error("handleOracle: daily inference allocation used up");
        return json({ error: ERRORS.sleeps }, 429, { "retry-after": String(secondsUntilUtcMidnight()) });
      }
      throw err;
    }

    const utterance = cleanUtterance(extractText(result));
    if (!utterance) {
      return json({ error: ERRORS.silent }, 502);
    }

    const payload = { utterance };
    if (cache) {
      const stored = new Response(JSON.stringify(payload), {
        headers: { "content-type": "application/json", "cache-control": `public, max-age=${CACHE_TTL_SECONDS}` }
      });
      const put = Promise.resolve().then(() => cache.put(cacheKey, stored)).catch(err => console.error("handleOracle: cache put failed", err));
      if (ctx?.waitUntil) ctx.waitUntil(put); else await put;
    }

    return json(payload);
  } catch (err) {
    console.error("handleOracle:", err);
    return json({ error: ERRORS.passedOut }, 500);
  }
}

// A broken cache never costs a visitor their remark: any failure here falls
// through to inference.
async function openCache() {
  if (typeof caches === "undefined") return null;
  try {
    return await caches.open(CACHE_NAME);
  } catch (err) {
    console.error("handleOracle: cache open failed", err);
    return null;
  }
}

async function readCached(cache, key) {
  if (!cache) return null;
  try {
    const hit = await cache.match(key);
    if (!hit) return null;
    const payload = await hit.json();
    return typeof payload?.utterance === "string" && payload.utterance ? { utterance: payload.utterance } : null;
  } catch (err) {
    console.error("handleOracle: cache read failed", err);
    return null;
  }
}

// One visitor usually holds a whole IPv6 /64, so count IPv6 clients by their
// /64 prefix. IPv4 addresses (including IPv4-mapped IPv6) are used as they are.
export function rateLimitKey(ip) {
  if (typeof ip !== "string" || !ip.trim()) return "unknown";
  const address = ip.trim().toLowerCase().replace(/%.*$/, "");
  if (!address) return "unknown";
  if (!address.includes(":")) return address;
  const groups = expandIPv6(address);
  if (!groups) return address;
  if (groups.slice(0, 5).every(g => g === 0) && groups[5] === 0xffff) {
    return [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255].join(".");
  }
  return groups.slice(0, 4).map(g => g.toString(16)).join(":") + "::/64";
}

// Returns the eight 16-bit groups of an IPv6 address, or null if it is not one.
function expandIPv6(address) {
  let text = address;
  const v4 = text.match(/^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const octets = v4.slice(2).map(Number);
    if (octets.some(o => o > 255)) return null;
    text = v4[1] + ((octets[0] << 8) | octets[1]).toString(16) + ":" + ((octets[2] << 8) | octets[3]).toString(16);
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parse = part => (part ? part.split(":") : []);
  const head = parse(halves[0]);
  const tail = halves.length === 2 ? parse(halves[1]) : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (!groups.every(g => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map(g => parseInt(g, 16));
}

// Browsers always send Origin on cross-origin POSTs; reject those so other
// sites cannot spend inference on our behalf. Requests without Origin (curl,
// scripts) are left to the rate limiter.
function isSameOrigin(request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return false;
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  return true;
}

// Returns the drink, null for a well-formed request naming an unknown drink,
// or undefined for a malformed request. Accepts { id } and, for pages loaded
// before ids were sent, { mystical_name, real_name }.
function findDrink(body) {
  if (body.id !== undefined) {
    if (typeof body.id !== "string") return undefined;
    return DRINKS_BY_ID.get(body.id) ?? null;
  }
  if (typeof body.mystical_name !== "string" || typeof body.real_name !== "string") return undefined;
  const mystical = body.mystical_name.trim();
  const real = body.real_name.trim();
  if (!mystical || !real) return undefined;
  return DRINKS_BY_NAME.get(mystical + "\n" + real) ?? null;
}

class BodyTooLarge extends Error {}
class OracleTimeout extends Error {}

async function readBody(request, limit) {
  const declared = Number(request.headers.get("content-length"));
  if (declared > limit) throw new BodyTooLarge();
  if (!request.body) return "";

  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw new BodyTooLarge();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new OracleTimeout()), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function secondsUntilUtcMidnight() {
  const now = Date.now();
  const midnight = new Date(now);
  midnight.setUTCHours(24, 0, 0, 0);
  return Math.max(1, Math.ceil((midnight.getTime() - now) / 1000));
}

// Workers AI can return the text in several shapes across models — handle all
function extractText(result) {
  if (typeof result === "string") return result;
  if (typeof result?.response === "string") return result.response;
  if (typeof result?.result?.response === "string") return result.result.response;
  if (Array.isArray(result?.choices) && result.choices.length > 0) {
    const content = result.choices[0]?.message?.content;
    return typeof content === "string" ? content : "";
  }
  if (typeof result?.result === "string") return result.result;
  return "";
}

const QUOTE_PAIRS = { '"': '"”', "“": "”\"", "'": "'’", "‘": "’'" };

// Where the quote opening the text closes, or -1. Only a remark that is one
// quotation from start to end is unwrapped: '"First." "Second."' is two.
// An apostrophe between letters (you're) does not close a single quote.
function closingQuoteIndex(text) {
  const closers = QUOTE_PAIRS[text[0]];
  if (!closers) return -1;
  for (let i = 1; i < text.length; i++) {
    if (!closers.includes(text[i])) continue;
    if ("'’".includes(text[i]) && /\p{L}/u.test(text[i - 1]) && /\p{L}/u.test(text[i + 1] ?? "")) continue;
    return i;
  }
  return -1;
}

// The page wraps the remark in its own decorative quotes, so strip any the
// model adds, and keep the remark to a couple of sentences.
export function cleanUtterance(text) {
  let utterance = String(text).replace(/\s+/g, " ").trim();
  while (utterance.length > 1 && closingQuoteIndex(utterance) === utterance.length - 1) {
    utterance = utterance.slice(1, -1).trim();
  }
  if (utterance.length > MAX_UTTERANCE_CHARS) {
    utterance = utterance.slice(0, MAX_UTTERANCE_CHARS).replace(/\s+\S*$/, "") + "…";
  }
  return utterance;
}

function userPrompt(drink, mood) {
  const ingredients = drink.ingredients.map(i => `${i.amount} ${i.name}`).join(", ");
  return `The customer ordered: ${drink.real_name}. It contains: ${ingredients}. Their budget: ${drink.tier}. Their mood: ${mood}.

What do you say to them?`;
}

const SYSTEM_PROMPT = `You are the bartender. You've been pouring drinks for twenty years. You've seen every fad come through the door. You have a dry sense of humor, you're observant, and you're a little tired — but fondly tired, the way a teacher is tired of their favorite students.

When someone orders a drink, you comment on it. One or two complete sentences. Your comments are based on three things you just noticed: what they ordered, what they said they could afford, and what mood they said they were in. You tease them a little. You notice the gap between what they said and what they actually want. You're never cruel, but you're always honest.

You talk like a real person, not a writer. You sound like someone who's had this conversation a hundred times. You don't explain your jokes. You don't announce what you're about to do. You just say the thing.

Example exchanges:

Archmage tier, weary mood, Yamazaki 18 Old Fashioned:
"You're drinking an eighteen-year-old Japanese whisky because you had a hard day at work. I hope it was a really hard day."

Tavern tier, celebratory mood, Rum and Coke:
"Rum and Coke is a perfectly respectable way to celebrate, and I mean that. Most people I watch celebrate are lying to themselves."

Merchant tier, amorous mood, French 75:
"A French 75 on a date means you want this person to think you have taste, which probably means you're still figuring out whether you do."

Alchemist tier, brooding mood, Sazerac:
"You ordered a Sazerac to brood, which tells me you know exactly what kind of evening you're setting up for yourself."

Merchant tier, contemplative mood, Negroni:
"You're going to sit with a Negroni and call it thinking, and by the second one you'll be explaining aperitivo culture to whoever's unlucky enough to be next to you."

Tavern tier, courageous mood, shot of whiskey:
"A well whiskey shot for courage is a time-honored strategy, and it works about as well as it ever has."

Archmage tier, celebratory mood, vintage Sazerac:
"Vintage rye to celebrate. I'm not going to ask what you're celebrating, but I hope it's worth the pour."

Alchemist tier, amorous mood, Paper Plane:
"The Paper Plane is a first-date drink for people who've been on enough first dates to know what they're doing. I wish you well."

Reply with one or two complete sentences. That's it.`;

export function json(obj, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...API_HEADERS, ...extraHeaders }
  });
}
