import { z } from "zod";

const schema = z.object({
  PORT: z.coerce.number().int().positive().default(8080),
  OIDC_ISSUERS: z.string().min(1),
  OIDC_AUDIENCES: z.string().default(""),
  OPENAPI_SERVER_URL: z.string().default("/community"),
  COMMUNITY_INTEGRATION_ENABLED: z.string().default("false").transform((value) => value.toLowerCase() === "true"),
  DISCOURSE_URL: z.string().url().default("http://discourse.discourse.svc.cluster.local"),
  DISCOURSE_INTEGRATION_API_KEY: z.string().default(""),
  DISCOURSE_API_USERNAME: z.string().min(1).default("administrator"),
  DISCOURSE_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(15000),
});

export function loadConfig(environment: NodeJS.ProcessEnv = process.env) {
  const parsed = schema.parse(environment);
  return {
    port: parsed.PORT,
    oidcIssuers: parsed.OIDC_ISSUERS.split(",").map((value) => value.trim().replace(/\/$/, "")).filter(Boolean),
    oidcAudiences: parsed.OIDC_AUDIENCES.split(",").map((value) => value.trim()).filter(Boolean),
    openApiServerUrl: parsed.OPENAPI_SERVER_URL,
    integrationEnabled: parsed.COMMUNITY_INTEGRATION_ENABLED,
    discourseUrl: parsed.DISCOURSE_URL.replace(/\/$/, ""),
    discourseApiKey: parsed.DISCOURSE_INTEGRATION_API_KEY,
    discourseApiUsername: parsed.DISCOURSE_API_USERNAME,
    discourseRequestTimeoutMs: parsed.DISCOURSE_REQUEST_TIMEOUT_MS,
  };
}
