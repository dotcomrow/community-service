import assert from "node:assert/strict";
import test from "node:test";
import { extractBearer, stableIdentityId } from "../src/auth.js";

test("requires the stable global identity claim", () => {
  assert.equal(extractBearer("Bearer token"), "token");
  assert.equal(stableIdentityId({ suncoast_identity_id: "google:123" }), "google:123");
  assert.equal(stableIdentityId({ sub: "keycloak-only" }), null);
});
