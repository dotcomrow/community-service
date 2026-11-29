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
    "/latest.json?page=0": { topic_list: { topics: [
      { id: 9, title: "Welcome", excerpt: "<p>Hello community</p>", category_id: 4, posts_count: 3, last_posted_at: "2026-11-29T12:00:00Z", tags: [] },
      { id: 10, title: "Preview", excerpt: "<p>Preview only</p>", category_id: 4, posts_count: 1, last_posted_at: "2026-11-29T13:00:00Z", tags: ["preview"] },
    ] } },
  });
  assert.deepEqual(await instance.listCategories(identity, "production"), { categories: [{ id: "4", name: "Platform", description: "Build together", topicCount: 2 }] });
  assert.deepEqual(await instance.listTopics(identity, { page: 1 }, "production"), { topics: [{ id: "9", title: "Welcome", excerpt: "Hello community", categoryId: "4", replyCount: 2, updatedAt: "2026-11-29T12:00:00Z" }], page: 1, hasMore: false });
  assert.deepEqual(await instance.listTopics(identity, { page: 1 }, "preview"), { topics: [{ id: "10", title: "Preview", excerpt: "Preview only", categoryId: "4", replyCount: 0, updatedAt: "2026-11-29T13:00:00Z" }], page: 1, hasMore: false });
  assert.equal(requests[0]?.headers.get("api-key"), "test-key");
  assert.equal(requests[0]?.headers.get("api-username"), "administrator");
});

test("maps an existing OIDC identity and creates a topic as that member", async () => {
  const { instance, requests } = gateway({
    "/u/by-external/oidc/identity-1.json": { user: { username: "mapped_member" } },
    "GET /t/external_id/sc-4746b5098885182b697bd707ff03247d51961ac0": { status: 404 },
    "POST /posts.json": { id: 41, topic_id: 19, username: "mapped_member" },
    "/t/19.json": { id: 19, title: "A useful title", excerpt: "A sufficiently long topic body.", category_id: 4, posts_count: 1, last_posted_at: "2026-11-29T12:00:00Z" },
  });
  const result = await instance.createTopic(identity, { categoryId: "4", title: "A useful title", body: "A sufficiently long topic body." }, "request-key-123", "production");
  assert.equal(result.topic.id, "19");
  const create = requests.find((request) => request.method === "POST" && request.url.endsWith("/posts.json"));
  assert.equal(create?.headers.get("api-username"), "mapped_member");
  assert.deepEqual(create?.body, {
    title: "A useful title",
    raw: "A sufficiently long topic body.",
    category: 4,
    external_id: "sc-4746b5098885182b697bd707ff03247d51961ac0",
  });
});

test("reuses an account linked to the current OIDC subject when the stable identity is not mapped", async () => {
  const { instance, requests } = gateway({
    "GET /u/by-external/oidc/identity-1.json": { status: 404 },
    "/u/by-external/oidc/subject-1.json": { user: { username: "legacy_oidc_member" } },
    "GET /t/external_id/sc-4746b5098885182b697bd707ff03247d51961ac0": { status: 404 },
    "POST /posts.json": { id: 41, topic_id: 19, username: "legacy_oidc_member" },
    "/t/19.json": { id: 19, title: "A useful title", excerpt: "A sufficiently long topic body.", category_id: 4, posts_count: 1, last_posted_at: "2026-11-29T12:00:00Z" },
  });
  const result = await instance.createTopic(identity, { categoryId: "4", title: "A useful title", body: "A sufficiently long topic body." }, "request-key-123", "production");
  assert.equal(result.topic.id, "19");
  assert.equal(requests.some((request) => request.url.endsWith("/users.json")), false);
  const create = requests.find((request) => request.method === "POST" && request.url.endsWith("/posts.json"));
  assert.equal(create?.headers.get("api-username"), "legacy_oidc_member");
});

test("reuses exactly one active Discourse account with the signed identity email", async () => {
  const { instance, requests } = gateway({
    "GET /u/by-external/oidc/identity-1.json": { status: 404 },
    "GET /u/by-external/oidc/subject-1.json": { status: 404 },
    "GET /admin/users/list/active.json?filter=Administrator%40suncoast.systems": [
      { id: 1, username: "administrator", email: "administrator@suncoast.systems", active: true },
      { id: 2, username: "unrelated", email: "other@suncoast.systems", active: true },
    ],
    "GET /t/external_id/sc-4746b5098885182b697bd707ff03247d51961ac0": { status: 404 },
    "POST /posts.json": { id: 41, topic_id: 19, username: "administrator" },
    "/t/19.json": { id: 19, title: "A useful title", excerpt: "A sufficiently long topic body.", category_id: 4, posts_count: 1, last_posted_at: "2026-11-29T12:00:00Z" },
  });
  const result = await instance.createTopic({ ...identity, email: "Administrator@suncoast.systems" }, { categoryId: "4", title: "A useful title", body: "A sufficiently long topic body." }, "request-key-123", "production");
  assert.equal(result.topic.id, "19");
  assert.equal(requests.some((request) => request.url.endsWith("/users.json")), false);
  const create = requests.find((request) => request.method === "POST" && request.url.endsWith("/posts.json"));
  assert.equal(create?.headers.get("api-username"), "administrator");
});

test("provisions a passwordless Discourse member linked to OIDC on first post", async () => {
  let lookups = 0;
  const { requests } = gateway({
    "GET /u/by-external/oidc/identity-1.json": { status: 404 },
    "POST /users.json": { success: true, user_id: 12 },
    "GET /t/external_id/sc-4746b5098885182b697bd707ff03247d51961ac0": { status: 404 },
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
    if (url.endsWith("/u/by-external/oidc/subject-1.json")) {
      return new Response("{}", { status: 404 });
    }
    if (url.includes("/admin/users/list/active.json?filter=")) {
      return new Response("[]", { status: 200 });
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
  await firstLoginGateway.createTopic({ ...identity, email: "member@example.com", displayName: "Member Name" }, { categoryId: "4", title: "A useful title", body: "A sufficiently long topic body." }, "request-key-123", "production");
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
    "/t/19.json": { id: 19, title: "A useful title", category_id: 4, posts_count: 1, tags: [], post_stream: { posts: [] } },
    "/u/by-external/oidc/identity-1.json": { user: { username: "mapped_member" } },
    "POST /posts.json": { id: 42, username: "mapped_member", name: "Member Name", cooked: "<p>Thanks</p>", created_at: "2026-11-29T12:30:00Z" },
  });
  const result = await instance.createReply(identity, "19", { body: "Thanks for sharing." }, "reply-key-123", "production");
  assert.equal(result.post.id, "42");
  const create = requests.find((request) => request.method === "POST");
  assert.equal(create?.headers.get("api-username"), "mapped_member");
  assert.deepEqual(create?.body, { raw: "Thanks for sharing.", topic_id: 19 });
});

test("tags preview topics and keeps them out of the production scope", async () => {
  const { instance, requests } = gateway({
    "/u/by-external/oidc/identity-1.json": { user: { username: "mapped_member" } },
    "GET /t/external_id/sc-959113922a83441ff1f82cfd5e0ca3615a90347b": { status: 404 },
    "POST /posts.json": { id: 51, topic_id: 29, username: "mapped_member" },
    "/t/29.json": { id: 29, title: "Preview discussion", category_id: 4, posts_count: 1, tags: ["preview"], last_posted_at: "2026-11-29T14:00:00Z" },
  });
  const result = await instance.createTopic(identity, { categoryId: "4", title: "Preview discussion", body: "This discussion belongs only to preview." }, "request-key-123", "preview");
  assert.equal(result.topic.id, "29");
  const create = requests.find((request) => request.method === "POST" && request.url.endsWith("/posts.json"));
  assert.deepEqual(create?.body, {
    title: "Preview discussion",
    raw: "This discussion belongs only to preview.",
    category: 4,
    external_id: "sc-959113922a83441ff1f82cfd5e0ca3615a90347b",
    tags: ["preview"],
  });
  await assert.rejects(() => instance.getTopic(identity, "29", "production"), /community_topic_not_found/);
});
