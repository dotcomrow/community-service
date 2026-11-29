import assert from "node:assert/strict";
import test from "node:test";
import { buildOpenApiSpec } from "../src/openapi.js";

test("publishes only the approved community operations", () => {
  const spec = buildOpenApiSpec("/community");
  assert.equal(spec.paths["/v1/categories"].get.operationId, "listCommunityCategories");
  assert.equal(spec.paths["/v1/topics"].post.operationId, "createCommunityTopic");
  assert.equal(spec.paths["/v1/topics"].post.parameters[0].name, "X-Suncoast-Release-Channel");
  assert.equal(spec.paths["/v1/topics"].post.parameters[0].required, true);
  assert.deepEqual(spec.security, [{ bearerAuth: [] }]);
});
