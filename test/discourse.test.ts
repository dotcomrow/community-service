import assert from "node:assert/strict";
import test from "node:test";
import { DiscourseCommunityGateway } from "../src/discourse.js";

const identity = { userId: "identity-1", subject: "subject-1", issuer: "https://auth.example/realms/external" };

function gateway(payloads: Record<string, unknown>) {
  const requests: Array<{ url: string; headers: Headers }> = [];
  const instance = new DiscourseCommunityGateway({
    baseUrl: "http://discourse.test",
    apiKey: "test-key",
    apiUsername: "administrator",
    timeoutMs: 1000,
    fetchImpl: async (input, init) => {
      const url = String(input);
      requests.push({ url, headers: new Headers(init?.headers) });
      const path = url.replace("http://discourse.test", "");
      return new Response(JSON.stringify(payloads[path] ?? {}), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  return { instance, requests };
}

test("normalizes authenticated category and topic reads", async () => {
  const { instance, requests } = gateway({
    "/categories.json?include_subcategories=true": { category_list: { categories: [{ id: 4, name: "Platform", description_text: "Build together", topic_count: 2 }] } },
    "/latest.json?page=0": { topic_list: { topics: [{ id: 9, title: "Welcome", excerpt: "<p>Hello community</p>", category_id: 4, posts_count: 3, last_posted_at: "2026-11-29T12:00:00Z" }] } },
  });
  assert.deepEqual(await instance.listCategories(identity), { categories: [{ id: "4", name: "Platform", description: "Build together", topicCount: 2 }] });
  assert.deepEqual(await instance.listTopics(identity, { page: 1 }), { topics: [{ id: "9", title: "Welcome", excerpt: "Hello community", categoryId: "4", replyCount: 2, updatedAt: "2026-11-29T12:00:00Z" }], page: 1, hasMore: false });
  assert.equal(requests[0]?.headers.get("api-key"), "test-key");
  assert.equal(requests[0]?.headers.get("api-username"), "administrator");
});

test("keeps writes disabled until per-user Discourse identity mapping is enabled", async () => {
  const { instance } = gateway({});
  await assert.rejects(() => instance.createTopic(identity, { categoryId: "4", title: "A useful title", body: "A sufficiently long topic body." }, "request-key-123"), /community_writes_require_identity_mapping/);
});
