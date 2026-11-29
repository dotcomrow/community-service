import assert from "node:assert/strict";
import test from "node:test";
import { DiscourseCommunityGateway } from "../src/discourse.js";

const identity = { userId: "identity-1", subject: "subject-1", issuer: "https://auth.example/realms/external" };

type TestResponse = { status?: number; body?: unknown } | unknown;

function gateway(payloads: Record<string, TestResponse>) {
  const requests: Array<{ url: string; method: string; headers: Headers; body?: unknown }> = [];
  const instance = new DiscourseCommunityGateway({
    baseUrl: "http://discourse.test",
    apiKey: "test-key",
    apiUsername: "administrator",
    timeoutMs: 1000,
    fetchImpl: async (input, init) => {
      const url = String(input);
      const path = url.replace("http://discourse.test", "");
      const configured = payloads[`${init?.method ?? "GET"} ${path}`] ?? payloads[path] ?? {};
      const response = configured && typeof configured === "object" && "status" in configured
        ? configured as { status?: number; body?: unknown }
        : { body: configured };
      requests.push({ url, method: init?.method ?? "GET", headers: new Headers(init?.headers), body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(JSON.stringify(response.body ?? {}), { status: response.status ?? 200, headers: { "content-type": "application/json" } });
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

test("maps an existing OIDC identity and creates a topic as that member", async () => {
  const { instance, requests } = gateway({
    "/u/by-external/oidc/identity-1.json": { user: { username: "mapped_member" } },
    "GET /t/external_id/sc-38af8df9b4b7582509f6cf84c5a1ad80d66fd6c4": { status: 404 },
    "POST /posts.json": { id: 41, topic_id: 19, username: "mapped_member" },
    "/t/19.json": { id: 19, title: "A useful title", excerpt: "A sufficiently long topic body.", category_id: 4, posts_count: 1, last_posted_at: "2026-11-29T12:00:00Z" },
  });
  const result = await instance.createTopic(identity, { categoryId: "4", title: "A useful title", body: "A sufficiently long topic body." }, "request-key-123");
  assert.equal(result.topic.id, "19");
  const create = requests.find((request) => request.method === "POST" && request.url.endsWith("/posts.json"));
  assert.equal(create?.headers.get("api-username"), "mapped_member");
  assert.deepEqual(create?.body, {
    title: "A useful title",
    raw: "A sufficiently long topic body.",
    category: 4,
    external_id: "sc-38af8df9b4b7582509f6cf84c5a1ad80d66fd6c4",
  });
});

test("provisions a passwordless Discourse member linked to OIDC on first post", async () => {
  let lookups = 0;
  const { requests } = gateway({
    "GET /u/by-external/oidc/identity-1.json": { status: 404 },
    "POST /users.json": { success: true, user_id: 12 },
    "GET /t/external_id/sc-38af8df9b4b7582509f6cf84c5a1ad80d66fd6c4": { status: 404 },
    "POST /posts.json": { id: 41, topic_id: 19, username: "sun_member" },
    "/t/19.json": { id: 19, title: "A useful title", category_id: 4, posts_count: 1, last_posted_at: "2026-11-29T12:00:00Z" },
  });
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/u/by-external/oidc/identity-1.json")) {
      lookups += 1;
      const body = lookups === 1 ? {} : { user: { username: "sun_member" } };
      return new Response(JSON.stringify(body), { status: lookups === 1 ? 404 : 200 });
    }
    const path = url.replace("http://discourse.test", "");
    const response = path === "/users.json" ? { success: true, user_id: 12 }
      : path.startsWith("/t/external_id/") ? {}
      : path === "/posts.json" ? { id: 41, topic_id: 19 }
      : { id: 19, title: "A useful title", category_id: 4, posts_count: 1, last_posted_at: "2026-11-29T12:00:00Z" };
    const status = path.startsWith("/t/external_id/") ? 404 : 200;
    requests.push({ url, method: init?.method ?? "GET", headers: new Headers(init?.headers), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(response), { status });
  };
  const firstLoginGateway = new DiscourseCommunityGateway({ baseUrl: "http://discourse.test", apiKey: "test-key", apiUsername: "administrator", timeoutMs: 1000, fetchImpl });
  await firstLoginGateway.createTopic({ ...identity, email: "member@example.com", displayName: "Member Name" }, { categoryId: "4", title: "A useful title", body: "A sufficiently long topic body." }, "request-key-123");
  const createUser = requests.find((request) => request.url.endsWith("/users.json"));
  assert.equal(createUser?.body && "password" in (createUser.body as Record<string, unknown>), false);
  assert.deepEqual(createUser?.body, {
    name: "Member Name",
    email: "member@example.com",
    username: "sun_3ff34ed40e9a",
    active: true,
    approved: true,
    external_ids: { oidc: "identity-1" },
  });
});

test("creates replies as the mapped OIDC member", async () => {
  const { instance, requests } = gateway({
    "/u/by-external/oidc/identity-1.json": { user: { username: "mapped_member" } },
    "POST /posts.json": { id: 42, username: "mapped_member", name: "Member Name", cooked: "<p>Thanks</p>", created_at: "2026-11-29T12:30:00Z" },
  });
  const result = await instance.createReply(identity, "19", { body: "Thanks for sharing." }, "reply-key-123");
  assert.equal(result.post.id, "42");
  const create = requests.find((request) => request.method === "POST");
  assert.equal(create?.headers.get("api-username"), "mapped_member");
  assert.deepEqual(create?.body, { raw: "Thanks for sharing.", topic_id: 19 });
});
