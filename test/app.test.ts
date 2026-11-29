import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import request from "supertest";
import { createApp } from "../src/app.js";
import type { CommunityGateway, CommunityIdentity, CommunityScope } from "../src/domain.js";

const identity: CommunityIdentity = { userId: "google:123", subject: "keycloak-subject", issuer: "https://identity.example/realms/external" };
class FakeGateway implements CommunityGateway {
  receivedScope: CommunityScope | null = null;
  async readiness() { return { ready: true }; }
  async listCategories(received: CommunityIdentity, scope: CommunityScope) { assert.equal(received.userId, identity.userId); this.receivedScope = scope; return { categories: [{ id: "1", name: "General", description: null, topicCount: 0 }] }; }
  async listTopics(_identity: CommunityIdentity, query: { categoryId?: string; q?: string; page: number }) { return { topics: [], page: query.page, hasMore: false }; }
  async getTopic(): Promise<never> { throw new Error("not used"); }
  async createTopic(): Promise<never> { throw new Error("not used"); }
  async createReply(): Promise<never> { throw new Error("not used"); }
}

const authenticated: express.RequestHandler = (req, _res, next) => { req.identity = identity; next(); };
const unauthenticated: express.RequestHandler = (_req, res) => { res.status(401).json({ error: "missing_bearer_token" }); };

test("requires authentication for every community route", async () => {
  const app = createApp({ gateway: new FakeGateway(), authenticate: unauthenticated, openApiSpec: {} });
  assert.equal((await request(app).get("/v1/categories")).status, 401);
  assert.equal((await request(app).get("/v1/topics")).status, 401);
  assert.equal((await request(app).post("/v1/topics").send({})).status, 401);
});

test("passes only verified identity context to the gateway", async () => {
  const gateway = new FakeGateway();
  const app = createApp({ gateway, authenticate: authenticated, openApiSpec: {} });
  const response = await request(app).get("/v1/categories").set("X-Suncoast-Release-Channel", "preview");
  assert.equal(response.status, 200);
  assert.equal(response.body.categories[0].name, "General");
  assert.equal(gateway.receivedScope, "preview");
});

test("validates topic query parameters", async () => {
  const app = createApp({ gateway: new FakeGateway(), authenticate: authenticated, openApiSpec: {} });
  assert.equal((await request(app).get("/v1/topics?page=0").set("X-Suncoast-Release-Channel", "production")).status, 400);
});

test("requires a valid shell release channel", async () => {
  const app = createApp({ gateway: new FakeGateway(), authenticate: authenticated, openApiSpec: {} });
  assert.equal((await request(app).get("/v1/categories")).status, 400);
  assert.equal((await request(app).get("/v1/categories").set("X-Suncoast-Release-Channel", "staging")).status, 400);
});
