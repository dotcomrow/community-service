import { z } from "zod";

export type CommunityIdentity = {
  userId: string;
  subject: string;
  issuer: string;
  email?: string;
  displayName?: string;
};
export type CommunityScope = "preview" | "production";

export type CommunityCategory = { id: string; name: string; description: string | null; topicCount: number | null };
export type CommunityTopicSummary = { id: string; title: string; excerpt: string; categoryId: string; replyCount: number; updatedAt: string };
export type CommunityPost = { id: string; authorName: string; bodyHtml: string; createdAt: string; updatedAt: string | null };
export type CommunityTopic = CommunityTopicSummary & { posts: CommunityPost[] };

export const listTopicsQuery = z.object({
  categoryId: z.string().trim().min(1).max(80).optional(),
  q: z.string().trim().min(2).max(120).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
}).strict();
export const topicId = z.string().regex(/^[1-9][0-9]{0,11}$/);
export const createTopicInput = z.object({ categoryId: z.string().trim().min(1).max(80), title: z.string().trim().min(5).max(160), body: z.string().trim().min(20).max(20000) }).strict();
export const createReplyInput = z.object({ body: z.string().trim().min(2).max(20000) }).strict();

export interface CommunityGateway {
  readiness(): Promise<{ ready: boolean; reason?: string }>;
  listCategories(identity: CommunityIdentity, scope: CommunityScope): Promise<{ categories: CommunityCategory[] }>;
  listTopics(identity: CommunityIdentity, query: z.infer<typeof listTopicsQuery>, scope: CommunityScope): Promise<{ topics: CommunityTopicSummary[]; page: number; hasMore: boolean }>;
  getTopic(identity: CommunityIdentity, id: string, scope: CommunityScope): Promise<{ topic: CommunityTopic }>;
  createTopic(identity: CommunityIdentity, input: z.infer<typeof createTopicInput>, idempotencyKey: string, scope: CommunityScope): Promise<{ topic: CommunityTopicSummary }>;
  createReply(identity: CommunityIdentity, id: string, input: z.infer<typeof createReplyInput>, idempotencyKey: string, scope: CommunityScope): Promise<{ post: CommunityPost }>;
}

export class IntegrationUnavailableError extends Error {
  readonly statusCode = 503;
  constructor(message = "community_integration_not_configured") { super(message); }
}

export class CommunityIdentityError extends Error {
  readonly statusCode = 422;
  constructor(message = "community_identity_cannot_be_mapped") { super(message); }
}

export class CommunityNotFoundError extends Error {
  readonly statusCode = 404;
  constructor(message = "community_topic_not_found") { super(message); }
}

export class DisabledCommunityGateway implements CommunityGateway {
  async readiness() { return { ready: true, reason: "discourse_adapter_disabled_for_review" }; }
  async listCategories(): Promise<never> { throw new IntegrationUnavailableError(); }
  async listTopics(): Promise<never> { throw new IntegrationUnavailableError(); }
  async getTopic(): Promise<never> { throw new IntegrationUnavailableError(); }
  async createTopic(): Promise<never> { throw new IntegrationUnavailableError(); }
  async createReply(): Promise<never> { throw new IntegrationUnavailableError(); }
}
