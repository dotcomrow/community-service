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
  const categoryResponse = { category_list: { categories: [{ id: 4, name: "Platform", description_text: "Build together", topic_count: 2 }] } };
  const feed = { topic_list: { topics: [
      { id: 9, title: "Welcome", excerpt: "<p>Hello community</p>", category_id: 4, posts_count: 3, last_posted_at: "2026-11-29T12:00:00Z", tags: ["production"] },
      { id: 10, title: "Preview", excerpt: "<p>Preview only</p>", category_id: 4, posts_count: 1, last_posted_at: "2026-11-29T13:00:00Z", tags: ["preview"] },
    { id: 11, title: "Unclassified", tags: [] },
    { id: 12, title: "Conflicting labels", tags: ["preview", "production"] },
  ] } };
  const { instance, requests } = gateway({
    "/categories.json?include_subcategories=true": categoryResponse,
    "/tag/production/l/latest.json?page=0": feed,
    "/tag/preview/l/latest.json?page=0": feed,
  });
  assert.deepEqual(await instance.listCategories(identity, "production"), { categories: [{ id: "4", name: "Platform", description: "Build together", topicCount: null }] });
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
    "/t/19.json": { id: 19, title: "A useful title", excerpt: "A sufficiently long topic body.", category_id: 4, posts_count: 1, last_posted_at: "2026-11-29T12:00:00Z", tags: ["production"] },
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
    tags: ["production"],
  });
});

test("reuses an account linked to the current OIDC subject when the stable identity is not mapped", async () => {
  const { instance, requests } = gateway({
    "GET /u/by-external/oidc/identity-1.json": { status: 404 },
    "/u/by-external/oidc/subject-1.json": { user: { username: "legacy_oidc_member" } },
    "GET /t/external_id/sc-4746b5098885182b697bd707ff03247d51961ac0": { status: 404 },
    "POST /posts.json": { id: 41, topic_id: 19, username: "legacy_oidc_member" },
    "/t/19.json": { id: 19, title: "A useful title", excerpt: "A sufficiently long topic body.", category_id: 4, posts_count: 1, last_posted_at: "2026-11-29T12:00:00Z", tags: ["production"] },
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
    "/t/19.json": { id: 19, title: "A useful title", excerpt: "A sufficiently long topic body.", category_id: 4, posts_count: 1, last_posted_at: "2026-11-29T12:00:00Z", tags: ["production"] },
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
    "/t/19.json": { id: 19, title: "A useful title", category_id: 4, posts_count: 1, last_posted_at: "2026-11-29T12:00:00Z", tags: ["production"] },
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
      : { id: 19, title: "A useful title", category_id: 4, posts_count: 1, last_posted_at: "2026-11-29T12:00:00Z", tags: ["production"] };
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
    "/t/19.json": { id: 19, title: "A useful title", category_id: 4, posts_count: 1, tags: ["production"], post_stream: { posts: [] } },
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

test("does not expose or accept replies on unclassified or conflicting topics", async () => {
  const { instance, requests } = gateway({
    "/t/37.json": { id: 37, tags: [] },
    "/t/38.json": { id: 38, tags: ["preview", "production"] },
  });
  for (const scope of ["preview", "production"] as const) {
    for (const id of ["37", "38"]) {
      await assert.rejects(() => instance.getTopic(identity, id, scope), /community_topic_not_found/);
      await assert.rejects(() => instance.createReply(identity, id, { body: "A test reply" }, "reply-key-123", scope), /community_topic_not_found/);
    }
  }
  assert(requests.every((request) => request.method === "GET"));
});

test("provisions the environment tags before creating a topic if the production tag is missing", async () => {
  const requests: Array<{ path: string; method: string; body?: unknown }> = [];
  let initialized = false;
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = String(input).replace("http://discourse.test", "");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ path, method, body });
    if (path === "/tag/production.json") return Response.json({}, { status: initialized ? 200 : 404 });
    if (path === "/tag_groups.json" && method === "POST") {
      initialized = true;
      return Response.json({ tag_group: { id: 7 } });
    }
    if (path === "/tag_groups.json") return Response.json({ tag_groups: [] });
    if (path.includes("by-external")) return Response.json({ user: { username: "mapped_member" } });
    if (path.startsWith("/t/external_id/")) return Response.json({}, { status: 404 });
    if (path === "/posts.json") return Response.json({ topic_id: 42 });
    return Response.json({ id: 42, tags: ["production"] });
  };
  const instance = new DiscourseCommunityGateway({ baseUrl: "http://discourse.test", apiKey: "test-key", apiUsername: "administrator", timeoutMs: 1000, fetchImpl });
  const result = await instance.createTopic(identity, { categoryId: "4", title: "A useful title", body: "A sufficiently long topic body." }, "request-key-123", "production");
  assert.equal(result.topic.id, "42");
  const writes = requests.filter((request) => request.method === "POST");
  assert.equal(writes[0]?.path, "/tag_groups.json");
  assert.deepEqual(writes[0]?.body, { tag_group: { name: "Suncoast environments", tag_names: ["preview", "production"], one_per_topic: true } });
  assert.equal(writes[1]?.path, "/posts.json");
});

test("keeps the Staff feedback inbox out of Community in both environments", async () => {
  const privateTopics = [
    { id: 40, category_id: 3, tags: ["signal", "preview"] },
    { id: 41, category_id: 3, tags: ["signal", "production"] },
  ];
  const feed = { topic_list: { topics: privateTopics } };
  const { instance, requests } = gateway({
    "/categories.json?include_subcategories=true": { category_list: { categories: [{ id: 3, name: "Staff" }] } },
    "/tag/preview/l/latest.json?page=0": feed,
    "/tag/production/l/latest.json?page=0": feed,
    "/t/40.json": privateTopics[0],
    "/t/41.json": privateTopics[1],
  });

  for (const [scope, id] of [["preview", "40"], ["production", "41"]] as const) {
    assert.deepEqual((await instance.listCategories(identity, scope)).categories, []);
    assert.deepEqual((await instance.listTopics(identity, { page: 1 }, scope)).topics, []);
    await assert.rejects(() => instance.getTopic(identity, id, scope), /community_topic_not_found/);
    await assert.rejects(() => instance.createReply(identity, id, { body: "A private-topic reply" }, "reply-key", scope), /community_topic_not_found/);
    await assert.rejects(() => instance.createTopic(identity, { categoryId: "3", title: "A test title", body: "A sufficiently long message." }, "topic-key", scope), /community_topic_not_found/);
  }
  assert(requests.every((request) => request.method === "GET"));
});
