import { createHash } from "node:crypto";
import type { z } from "zod";
import {
  CommunityIdentityError,
  CommunityNotFoundError,
  IntegrationUnavailableError,
  type CommunityGateway,
  type CommunityIdentity,
  type CommunityPost,
  type CommunityScope,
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

function topicTagNames(value: unknown): string[] {
  return list(record(value).tags)
    .map((tag) => typeof tag === "string" ? tag.trim().toLowerCase() : text(record(tag).name).toLowerCase())
    .filter(Boolean);
}

// The integration reads as staff. Keep the Staff feedback inbox out of Community.
const STAFF_CATEGORY_ID = "3";

function isStaffTopic(value: unknown): boolean {
  return String(record(value).category_id ?? "") === STAFF_CATEGORY_ID;
}

function topicMatchesScope(value: unknown, scope: CommunityScope): boolean {
  const tags = topicTagNames(value);
  return !isStaffTopic(value) && tags.includes(scope) && !tags.includes(scope === "preview" ? "production" : "preview");
}

function communityPost(value: unknown): CommunityPost {
  const post = record(value);
  return {
    id: String(post.id ?? ""),
    authorName: text(post.name, text(post.username, "Community member")),
    bodyHtml: text(post.cooked),
    createdAt: text(post.created_at, new Date(0).toISOString()),
    updatedAt: text(post.updated_at) || null,
  };
}

function discourseUsername(identity: CommunityIdentity): string {
  return `sun_${createHash("sha256").update(identity.userId).digest("hex").slice(0, 12)}`;
}

function topicExternalId(identity: CommunityIdentity, idempotencyKey: string, scope: CommunityScope): string {
  return `sc-${createHash("sha256").update(`${identity.userId}:${scope}:${idempotencyKey}`).digest("hex").slice(0, 40)}`;
}

export class DiscourseCommunityGateway implements CommunityGateway {
  private tagSetup?: Promise<void>;

  constructor(private readonly options: {
    baseUrl: string;
    apiKey: string;
    apiUsername: string;
    timeoutMs: number;
    fetchImpl?: typeof fetch;
  }) {}

  private async request(path: string, options: {
    method?: "GET" | "POST" | "PUT";
    body?: JsonRecord;
    apiUsername?: string;
    allowStatuses?: number[];
  } = {}): Promise<{ status: number; payload: JsonRecord }> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.options.timeoutMs);
    try {
      const response = await (this.options.fetchImpl ?? fetch)(`${this.options.baseUrl}${path}`, {
        method: options.method ?? "GET",
        headers: {
          Accept: "application/json",
          ...(options.body ? { "Content-Type": "application/json" } : {}),
          "Api-Key": this.options.apiKey,
          "Api-Username": options.apiUsername ?? this.options.apiUsername,
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
      const body = await response.text();
      let payload: unknown = {};
      try { payload = body ? JSON.parse(body) : {}; } catch { payload = {}; }
      if (!response.ok && !options.allowStatuses?.includes(response.status)) {
        throw new IntegrationUnavailableError(`discourse_http_${response.status}`);
      }
      return { status: response.status, payload: Array.isArray(payload) ? { items: payload } : record(payload) };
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

  async listCategories(_identity: CommunityIdentity, _scope: CommunityScope) {
    const { payload } = await this.request("/categories.json?include_subcategories=true");
    const categories = list(record(payload.category_list).categories).map((value) => {
      const category = record(value);
      return {
        id: String(category.id ?? ""),
        name: text(category.name, "Community"),
        description: plainText(category.description_text ?? category.description) || null,
        topicCount: null,
      };
    }).filter((category) => category.id && category.id !== STAFF_CATEGORY_ID);
    return { categories };
  }

  async listTopics(_identity: CommunityIdentity, query: z.infer<typeof listTopicsQuery>, scope: CommunityScope) {
    const { payload } = await this.request(`/tag/${scope}/l/latest.json?page=${query.page - 1}`, { allowStatuses: [404] });
    let topics = list(record(payload.topic_list).topics)
      .filter((topic) => topicMatchesScope(topic, scope))
      .map(topicSummary)
      .filter((topic) => topic.id);
    if (query.categoryId) topics = topics.filter((topic) => topic.categoryId === query.categoryId);
    if (query.q) {
      const needle = query.q.toLowerCase();
      topics = topics.filter((topic) => `${topic.title} ${topic.excerpt}`.toLowerCase().includes(needle));
    }
    return { topics, page: query.page, hasMore: Boolean(record(payload.topic_list).more_topics_url) };
  }

  async getTopic(_identity: CommunityIdentity, id: string, scope: CommunityScope) {
    const { payload } = await this.request(`/t/${encodeURIComponent(id)}.json`);
    if (!topicMatchesScope(payload, scope)) throw new CommunityNotFoundError();
    const summary = topicSummary(payload);
    const posts: CommunityPost[] = list(record(payload.post_stream).posts).map(communityPost).filter((post) => post.id);
    const topic: CommunityTopic = { ...summary, posts };
    return { topic };
  }

  private async usernameByOidcIdentifier(identifier: string): Promise<string | null> {
    const lookupPath = `/u/by-external/oidc/${encodeURIComponent(identifier)}.json`;
    const lookup = await this.request(lookupPath, { allowStatuses: [404] });
    if (lookup.status === 404) return null;
    const user = record(lookup.payload.user);
    const username = text(user.username, text(lookup.payload.username));
    if (username) return username;
    throw new IntegrationUnavailableError("discourse_identity_response_invalid");
  }

  private async usernameByEmail(email: string): Promise<string | null> {
    const normalizedEmail = email.trim().toLowerCase();
    const { payload } = await this.request(`/admin/users/list/active.json?filter=${encodeURIComponent(email)}`);
    const matches = list(payload.items ?? payload.users)
      .map(record)
      .filter((user) => text(user.email).toLowerCase() === normalizedEmail);
    if (matches.length === 0) return null;
    if (matches.length !== 1) throw new IntegrationUnavailableError("discourse_identity_email_ambiguous");
    const username = text(matches[0]?.username);
    if (username) return username;
    throw new IntegrationUnavailableError("discourse_identity_response_invalid");
  }

  private async mappedUsername(identity: CommunityIdentity): Promise<string> {
    const lookupPath = `/u/by-external/oidc/${encodeURIComponent(identity.userId)}.json`;
    const stableUsername = await this.usernameByOidcIdentifier(identity.userId);
    if (stableUsername) return stableUsername;

    // Accounts created through Discourse's OIDC login before the stable
    // Suncoast identity claim was adopted are associated with the token subject.
    if (identity.subject !== identity.userId) {
      const subjectUsername = await this.usernameByOidcIdentifier(identity.subject);
      if (subjectUsername) return subjectUsername;
    }

    if (!identity.email) throw new CommunityIdentityError("community_identity_email_required");
    const emailUsername = await this.usernameByEmail(identity.email);
    if (emailUsername) return emailUsername;
    const username = discourseUsername(identity);
    const created = await this.request("/users.json", {
      method: "POST",
      body: {
        name: identity.displayName || identity.email.split("@")[0] || "Suncoast member",
        email: identity.email,
        username,
        active: true,
        approved: true,
        external_ids: { oidc: identity.userId },
      },
      allowStatuses: [400, 409, 422],
    });
    if (created.status === 200) {
      const resolved = await this.request(lookupPath, { allowStatuses: [404] });
      const resolvedUser = record(resolved.payload.user);
      const resolvedUsername = text(resolvedUser.username, text(resolved.payload.username, username));
      if (resolved.status === 200 && resolvedUsername) return resolvedUsername;
    }

    // A concurrent request may have completed the same first-login mapping.
    const raced = await this.request(lookupPath, { allowStatuses: [404] });
    const racedUser = record(raced.payload.user);
    const racedUsername = text(racedUser.username, text(raced.payload.username));
    if (raced.status === 200 && racedUsername) return racedUsername;
    throw new IntegrationUnavailableError(`discourse_identity_mapping_http_${created.status}`);
  }

  private async topicByExternalId(externalId: string, scope: CommunityScope): Promise<CommunityTopicSummary | null> {
    const response = await this.request(`/t/external_id/${encodeURIComponent(externalId)}`, { allowStatuses: [404] });
    if (response.status === 404) return null;
    if (!topicMatchesScope(response.payload, scope)) throw new CommunityNotFoundError();
    return topicSummary(response.payload);
  }

  private async ensureScopeTag(scope: CommunityScope): Promise<void> {
    const tagPath = `/tag/${scope}.json`;
    const current = await this.request(tagPath, { allowStatuses: [404] });
    if (current.status !== 404) return;

    // Only provision the two platform-owned tags, using the integration's
    // staff identity. The subsequent topic is still created as its author.
    this.tagSetup ??= this.createScopeTags().finally(() => { this.tagSetup = undefined; });
    await this.tagSetup;
    const confirmed = await this.request(tagPath, { allowStatuses: [404] });
    if (confirmed.status === 404) throw new IntegrationUnavailableError("discourse_scope_tag_unavailable");
  }

  private async createScopeTags(): Promise<void> {
    const name = "Suncoast environments";
    const groupPath = "/tag_groups.json";
    const { payload } = await this.request(groupPath);
    const group = list(payload.tag_groups).map(record).find((item) => item.name === name);
    const existingTags = [...list(group?.tag_names), ...list(group?.tags)]
      .map((value) => text(value, text(record(value).name))).filter(Boolean);
    const tag_names = [...new Set([...existingTags, "preview", "production"])];
    const groupId = group?.id == null ? null : encodeURIComponent(String(group.id));
    await this.request(groupId ? `/tag_groups/${groupId}.json` : groupPath, {
      method: groupId ? "PUT" : "POST",
      body: { tag_group: { name, tag_names, one_per_topic: true } },
      // A concurrent rollout replica may have created the group already.
      allowStatuses: groupId ? [] : [409, 422],
    });
  }

  async createTopic(identity: CommunityIdentity, input: z.infer<typeof createTopicInput>, idempotencyKey: string, scope: CommunityScope) {
    if (String(Number(input.categoryId)) === STAFF_CATEGORY_ID) throw new CommunityNotFoundError();
    const username = await this.mappedUsername(identity);
    const externalId = topicExternalId(identity, idempotencyKey, scope);
    const existing = await this.topicByExternalId(externalId, scope);
    if (existing) return { topic: existing };
    await this.ensureScopeTag(scope);

    const { payload } = await this.request("/posts.json", {
      method: "POST",
      apiUsername: username,
      body: {
        title: input.title,
        raw: input.body,
        category: Number(input.categoryId),
        external_id: externalId,
        tags: [scope],
      },
    });
    const topicId = String(payload.topic_id ?? record(payload.topic).id ?? "");
    if (!topicId) throw new IntegrationUnavailableError("discourse_topic_response_invalid");
    const { payload: topicPayload } = await this.request(`/t/${encodeURIComponent(topicId)}.json`, { apiUsername: username });
    if (!topicMatchesScope(topicPayload, scope)) throw new IntegrationUnavailableError("discourse_topic_scope_invalid");
    return { topic: topicSummary(topicPayload) };
  }

  async createReply(identity: CommunityIdentity, id: string, input: z.infer<typeof createReplyInput>, _idempotencyKey: string, scope: CommunityScope) {
    await this.getTopic(identity, id, scope);
    const username = await this.mappedUsername(identity);
    const { payload } = await this.request("/posts.json", {
      method: "POST",
      apiUsername: username,
      body: { raw: input.body, topic_id: Number(id) },
    });
    const post = communityPost(payload);
    if (!post.id) throw new IntegrationUnavailableError("discourse_reply_response_invalid");
    return { post };
  }
}
