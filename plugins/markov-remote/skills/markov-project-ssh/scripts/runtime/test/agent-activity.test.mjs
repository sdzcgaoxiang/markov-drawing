import assert from "node:assert/strict";
import test from "node:test";
import { preview, agentLabel, commandHint } from "../agent-activity.mjs";
import { workState, stepTitle } from "../agent-panel.mjs";

test("command hints stay distinct from reported purpose and result", () => {
  assert.equal(commandHint("python3 -m pytest -q"), "运行测试");
  assert.equal(stepTitle({ command: "my_unknown_tool --dry-run" }), "");
  assert.equal(stepTitle({ command: "pwd", purpose: "确认部署目录" }), "确认部署目录");
  assert.equal(workState({ status: "connected" }, { kind: "exec" }).label, "已提交");
  assert.equal(workState({ status: "connected" }, { kind: "report", status: "done" }).label, "已完成");
  assert.equal(workState({ status: "connected", controlled: true }, { kind: "exec" }).label, "人工接管");
  assert.equal(workState({ status: "connected" }, { kind: "exec", risky: true }).tone, "blocked");
});

test("agent previews limit length, shorten UUIDs and suppress common secrets", () => {
  for (const input of [
    "API_KEY=sample ./run",
    "curl -u user:sample example.invalid",
    "echo --token sample",
    "https://demo:sample@example.invalid",
    "Authorization: Bearer sample",
    "PASSWORD='sample'",
  ]) {
    assert.doesNotMatch(preview(input), /sample/);
  }
  assert.equal(preview("x".repeat(400)).length, 320);
  assert.equal(agentLabel("aa3d6148-9af4-4733-b258-e5fbbdee2a82", "abcdef1234"), "Agent · abcdef");
});
