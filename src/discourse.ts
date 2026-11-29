import type { z } from "zod";
import {
  IntegrationUnavailableError,
  type CommunityGateway,
  type CommunityIdentity,
  type CommunityPost,
  type CommunityTopic,
  type CommunityTopicSummary,
  type createReplyInput,
  type createTopicInput,
  type listTopicsQuery,
} from "./domain.js";

type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value.trim() : fallback;
}

function numeric(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function plainText(value: unknown): string {
  return text(value).replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

function topicSummary(value: unknown): CommunityTopicSummary {
  const topic = record(value);
  const id = String(topic.id ?? "");
  return {
    id,
    title: text(topic.title, text(topic.fancy_title, `Topic ${id}`)),
    excerpt: plainText(topic.excerpt ?? topic.blurb ?? ""),
    categoryId: String(topic.category_id ?? ""),
    replyCount: Math.max(0, numeric(topic.reply_count, numeric(topic.posts_count) - 1)),
    updatedAt: text(topic.last_posted_at, text(topic.bumped_at, new Date(0).toISOString())),
  };
}

export class DiscourseCommunityGateway implements CommunityGateway {
  constructor(private readonly options: {
    baseUrl: string;
    apiKey: string;
    apiUsername: string;
    timeoutMs: number;
    fetchImpl?: typeof fetch;
  }) {}

  private async request(path: string): Promise<JsonRecord> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.options.timeoutMs);
    try {
      const response = await (this.options.fetchImpl ?? fetch)(`${this.options.baseUrl}${path}`, {
        headers: {
          Accept: "application/json",
          "Api-Key": this.options.apiKey,
          "Api-Username": this.options.apiUsername,
        },
        signal: controller.signal,
      });
      const body = await response.text();
      let payload: unknown = {};
      try { payload = body ? JSON.parse(body) : {}; } catch { payload = {}; }
      if (!response.ok) throw new IntegrationUnavailableError(`discourse_http_${response.status}`);
      return record(payload);
    } catch (error) {
      if (error instanceof IntegrationUnavailableError) throw error;
      throw new IntegrationUnavailableError(error instanceof Error && error.name === "AbortError" ? "discourse_timeout" : "discourse_unavailable");
    } finally {
      clearTimeout(timeout);
    }
  }

  async readiness() {
    try {
      await this.request("/categories.json");
      return { ready: true };
    } catch (error) {
      return { ready: false, reason: error instanceof Error ? error.message : "discourse_unavailable" };
    }
  }

  async listCategories(_identity: CommunityIdentity) {
    const payload = await this.request("/categories.json?include_subcategories=true");
    const categories = list(record(payload.category_list).categories).map((value) => {
      const category = record(value);
      return {
        id: String(category.id ?? ""),
        name: text(category.name, "Community"),
        description: plainText(category.description_text ?? category.description) || null,
        topicCount: numeric(category.topic_count),
      };
    }).filter((category) => category.id);
    return { categories };
  }

  async listTopics(_identity: CommunityIdentity, query: z.infer<typeof listTopicsQuery>) {
    const payload = await this.request(`/latest.json?page=${query.page - 1}`);
    let topics = list(record(payload.topic_list).topics).map(topicSummary).filter((topic) => topic.id);
    if (query.categoryId) topics = topics.filter((topic) => topic.categoryId === query.categoryId);
    if (query.q) {
      const needle = query.q.toLowerCase();
      topics = topics.filter((topic) => `${topic.title} ${topic.excerpt}`.toLowerCase().includes(needle));
    }
    return { topics, page: query.page, hasMore: Boolean(record(payload.topic_list).more_topics_url) };
  }

  async getTopic(_identity: CommunityIdentity, id: string) {
    const payload = await this.request(`/t/${encodeURIComponent(id)}.json`);
    const summary = topicSummary(payload);
    const posts: CommunityPost[] = list(record(payload.post_stream).posts).map((value) => {
      const post = record(value);
      return {
        id: String(post.id ?? ""),
        authorName: text(post.name, text(post.username, "Community member")),
        bodyHtml: text(post.cooked),
        createdAt: text(post.created_at, new Date(0).toISOString()),
        updatedAt: text(post.updated_at) || null,
      };
    }).filter((post) => post.id);
    const topic: CommunityTopic = { ...summary, posts };
    return { topic };
  }

  async createTopic(_identity: CommunityIdentity, _input: z.infer<typeof createTopicInput>, _idempotencyKey: string): Promise<never> {
    throw new IntegrationUnavailableError("community_writes_require_identity_mapping");
  }

  async createReply(_identity: CommunityIdentity, _id: string, _input: z.infer<typeof createReplyInput>, _idempotencyKey: string): Promise<never> {
    throw new IntegrationUnavailableError("community_writes_require_identity_mapping");
  }
}
