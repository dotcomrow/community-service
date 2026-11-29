import { randomUUID } from "node:crypto";
import express, { type ErrorRequestHandler, type NextFunction, type RequestHandler } from "express";
import helmet from "helmet";
import { ZodError } from "zod";
import { createReplyInput, createTopicInput, listTopicsQuery, topicId, type CommunityGateway, type CommunityIdentity, type CommunityScope } from "./domain.js";

function requestLogger(req: express.Request, res: express.Response, next: NextFunction): void {
  const startedAt = Date.now();
  const requestId = req.header("x-request-id")?.trim() || randomUUID();
  res.setHeader("x-request-id", requestId);
  res.on("finish", () => console.info("[community-service] request", JSON.stringify({ request_id: requestId, method: req.method, path: req.path, status: res.statusCode, duration_ms: Date.now() - startedAt })));
  next();
}

function identity(req: express.Request): CommunityIdentity {
  if (!req.identity) throw Object.assign(new Error("authenticated_identity_required"), { statusCode: 401 });
  return req.identity;
}

function idempotencyKey(value: string | undefined): string {
  const key = value?.trim() ?? "";
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(key)) throw Object.assign(new Error("valid_idempotency_key_required"), { statusCode: 400 });
  return key;
}

function communityScope(value: string | undefined): CommunityScope {
  const normalized = value?.trim().toLowerCase();
  if (normalized === "preview" || normalized === "development") return "preview";
  if (normalized === "production") return "production";
  throw Object.assign(new Error("valid_release_channel_required"), { statusCode: 400 });
}

export function createApp(options: { gateway: CommunityGateway; authenticate: RequestHandler; openApiSpec: unknown }) {
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(express.json({ limit: "48kb", strict: true }));
  app.use(requestLogger);
  app.get("/healthz", (_req, res) => res.json({ ok: true, service: "community-service" }));
  app.get("/readyz", async (_req, res) => { const readiness = await options.gateway.readiness(); res.status(readiness.ready ? 200 : 503).json({ ok: readiness.ready, integration: readiness.reason ?? "ready" }); });
  app.get("/openapi.json", (_req, res) => res.json(options.openApiSpec));
  app.use("/v1", options.authenticate);
  app.get("/v1/categories", async (req, res) => res.json(await options.gateway.listCategories(identity(req), communityScope(req.header("x-suncoast-release-channel")))));
  app.get("/v1/topics", async (req, res) => res.json(await options.gateway.listTopics(identity(req), listTopicsQuery.parse(req.query), communityScope(req.header("x-suncoast-release-channel")))));
  app.get("/v1/topics/:topicId", async (req, res) => res.json(await options.gateway.getTopic(identity(req), topicId.parse(req.params.topicId), communityScope(req.header("x-suncoast-release-channel")))));
  app.post("/v1/topics", async (req, res) => res.status(201).json(await options.gateway.createTopic(identity(req), createTopicInput.parse(req.body), idempotencyKey(req.header("idempotency-key")), communityScope(req.header("x-suncoast-release-channel")))));
  app.post("/v1/topics/:topicId/replies", async (req, res) => res.status(201).json(await options.gateway.createReply(identity(req), topicId.parse(req.params.topicId), createReplyInput.parse(req.body), idempotencyKey(req.header("idempotency-key")), communityScope(req.header("x-suncoast-release-channel")))));
  const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof ZodError) { res.status(400).json({ error: "invalid_request", issues: error.issues }); return; }
    if (error instanceof SyntaxError && "body" in error) { res.status(400).json({ error: "invalid_json" }); return; }
    const statusCode = typeof error?.statusCode === "number" ? error.statusCode : 500;
    if (statusCode >= 500 && statusCode !== 503) console.error("[community-service] request failed", error);
    res.status(statusCode).json({ error: error instanceof Error ? error.message : "internal_error" });
  };
  app.use(errorHandler);
  return app;
}
