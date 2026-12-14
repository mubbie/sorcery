import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.js";

const drink = { mystical_name: "Spell", real_name: "Fizz" };
const ask = (body, result) => worker.fetch(new Request("https://test/api/drunken-oracle", {
  method: "POST", body: JSON.stringify(body)
}), { AI: { run: async () => result } });

test("rejects malformed drinks before calling the oracle", async () => {
  for (const body of [null, {}, { ...drink, real_name: " " }, { ...drink, ingredients: [null] }]) {
    assert.equal((await ask(body, "unexpected")).status, 400);
  }
});

test("only returns a final answer", async () => {
  for (const result of ["Fizz", { response: " Fizz " }, { result: { response: "Fizz" } },
    { choices: [{ message: { content: "Fizz" } }] }]) {
    assert.deepEqual(await (await ask(drink, result)).json(), { utterance: "Fizz" });
  }
  for (const result of [{ response: {} }, { choices: [null] },
    { choices: [{ message: { reasoning_content: "private" } }] }]) {
    const response = await ask(drink, result);
    assert.equal(response.status, 502);
    assert.doesNotMatch(await response.text(), /private/);
  }
});

test("unknown API routes and missing assets return 404", async () => {
  const env = { ASSETS: { fetch: async () => new Response("missing", { status: 404 }) } };
  for (const path of ["/api/missing", "/missing"]) {
    assert.equal((await worker.fetch(new Request("https://test" + path), env)).status, 404);
  }
});
