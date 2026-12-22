const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const sdk = require("node-appwrite");

for (const provider of ["lastlink", "cakto"]) {
  test(provider + ": matrícula e Ground sem voo, com reenvio", async () => {
    const docs = new Map();
    const posts = [];
    const db = {
      async listDocuments(_, collection) {
        const rows = {
          aircraft: { model_id: "mc01", registration: "GND-MC01" },
          profiles: { saga_user_id: "42" },
          settings: { $id: "session", settings_json: JSON.stringify({ cookies: { session: "test" } }) },
        };
        return { documents: [rows[collection]] };
      },
      async createDocument(_, collection, id, data) {
        if (docs.has(id)) throw Object.assign(new Error("Conflict"), { code: 409 });
        docs.set(id, { ...data, collection, $createdAt: new Date().toISOString() });
      },
      async getDocument(_, collection, id) { return docs.get(id); },
      async updateDocument() {},
    };
    const net = async (url, options) => {
      if (options.method === "POST") {
        assert.ok(url.endsWith("/credits"));
        posts.push(Object.fromEntries(new URLSearchParams(options.body)));
      }
      return new Response('<option value="GROUND"><input name="_token" value="test">' + (posts[0]?.notes || ""));
    };
    const env = {
      APPWRITE_FUNCTION_API_ENDPOINT: "https://test.invalid/v1",
      APPWRITE_AIRCRAFTS_COLLECTION_ID: "aircraft",
      APPWRITE_PROFILES_COLLECTION_ID: "profiles",
      APPWRITE_PLATFORM_SETTINGS_COLLECTION_ID: "settings",
    };
    const run = new Function("require", "module", "process", "fetch",
      readFileSync(__dirname + "/main.js", "utf8") + "\nreturn fulfillStudentCreditPurchase;")(
      name => name === "node-appwrite" ? { ...sdk, Databases: class { constructor() { return db; } } } : require(name),
      {}, { env }, net);
    const proposal = { $id: "proposal", products_json: JSON.stringify({
      kind: "student_credit_package", studentUserId: "student", snapshot: { hours: 0 },
      products: [{ id: "g", name: "Ground School - MC01", price: 500 }, { id: "m", name: "Matrícula", price: 350 }],
    }) };
    const args = ["receipt", proposal, { provider, eventAt: "2026-11-13" }];
    const first = await run(...args);
    assert.equal((await run(...args)).sagaStatus, "already_exists");
    assert.equal(docs.size, 3);
    assert.equal([...docs.values()].reduce((sum, d) => sum + d.amount_paid, 0), 850);
    assert.equal(docs.get(first.creditId).hours, 2);
    assert.equal(docs.get(first.creditId).aircraft_model_name, "Ground School - MC01");
    assert.equal(posts.length, 1);
    assert.equal(posts[0].aircraft_icao, "GROUND");
    assert.equal(posts[0].value, "500");
    assert.equal(posts[0].hours, "2");
    assert.ok(posts[0].notes.includes("GFV-CAKTO:" + first.creditId));
  });
}
