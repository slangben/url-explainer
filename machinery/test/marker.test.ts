import { test } from "node:test";
import assert from "node:assert/strict";
import { AGENT_MARKER, agentBody, isAgentWritten } from "../github/marker.ts";

test("agent-written text starts with 🤖 and carries the hidden marker", () => {
  const body = agentBody("Weekly report 2026-W50\n\nAll green.");
  assert.ok(body.startsWith("🤖 Weekly report 2026-W50"));
  assert.ok(body.trimEnd().endsWith(AGENT_MARKER));
  assert.equal(AGENT_MARKER, "<!-- autonomy-system -->");
});

test("marking is idempotent, and keeps an existing 🤖", () => {
  const once = agentBody("🤖 Already prefixed");
  assert.equal(agentBody(once), once);
  assert.ok(once.startsWith("🤖 Already prefixed"));
  assert.ok(!once.startsWith("🤖 🤖"));
});

test("only text with the marker counts as the agent's", () => {
  assert.equal(isAgentWritten(agentBody("x")), true);
  assert.equal(isAgentWritten("🤖 looks like the agent, but the owner wrote it"), false);
  assert.equal(isAgentWritten("Please also check mobile."), false);
  assert.equal(isAgentWritten(null), false);
});
