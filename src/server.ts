import { createApp } from "./app.js";
import { createAuthenticate } from "./auth.js";
import { loadConfig } from "./config.js";
import { DiscourseCommunityGateway } from "./discourse.js";
import { DisabledCommunityGateway } from "./domain.js";
import { buildOpenApiSpec } from "./openapi.js";

const config = loadConfig();
if (config.integrationEnabled && !config.discourseApiKey) throw new Error("DISCOURSE_INTEGRATION_API_KEY is required when the community integration is enabled.");
const gateway = config.integrationEnabled
  ? new DiscourseCommunityGateway({
      baseUrl: config.discourseUrl,
      apiKey: config.discourseApiKey,
      apiUsername: config.discourseApiUsername,
      timeoutMs: config.discourseRequestTimeoutMs,
    })
  : new DisabledCommunityGateway();
const app = createApp({ gateway, authenticate: createAuthenticate({ issuers: config.oidcIssuers, audiences: config.oidcAudiences }), openApiSpec: buildOpenApiSpec(config.openApiServerUrl) });
const server = app.listen(config.port, () => console.info(`[community-service] listening on ${config.port}; Discourse reads ${config.integrationEnabled ? "enabled" : "disabled"}`));
function shutdown(signal: string) { console.info(`[community-service] received ${signal}`); server.close(() => process.exit(0)); }
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
