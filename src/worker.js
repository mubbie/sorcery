// Cloudflare Worker for Sorcery
// Routes:
//   POST /api/drunken-oracle  -> handleOracle
//   everything else           -> static assets
//
// workerd treats every named export of this module as an entrypoint, so the
// default handler must stay its only export.

import { ERRORS, handleOracle, json } from "./oracle.js";
import { PAGE_HEADERS } from "./headers.js";

const ORACLE_PATH = "/api/drunken-oracle";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === ORACLE_PATH) {
      if (request.method !== "POST") {
        return json({ error: ERRORS.method }, 405, { allow: "POST" });
      }
      return handleOracle(request, env, ctx);
    }

    if (url.pathname.startsWith("/api/")) {
      return json({ error: "Not found" }, 404);
    }

    try {
      const response = await env.ASSETS.fetch(request);
      if (response.status === 404) {
        return serve404(request, env);
      }
      return response;
    } catch {
      return serve404(request, env);
    }
  }
};

async function serve404(request, env) {
  try {
    const page = await env.ASSETS.fetch(new Request(new URL('/404.html', request.url)));
    return new Response(page.body, {
      status: 404,
      headers: { 'content-type': 'text/html;charset=UTF-8', ...PAGE_HEADERS }
    });
  } catch {
    return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain;charset=UTF-8', ...PAGE_HEADERS } });
  }
}
