import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { registerSiteActions, runFrontAgentRead } from "./test-environment.mjs";

const { registry, scope, invoke } = await registerSiteActions("cost_cutter");
const manifest = JSON.parse(await readFile(new URL("../agent-manifest.json", import.meta.url), "utf8"));

test("manifest actions are registered as local-only page actions", () => {
  const actions = registry.catalog(scope);
  assert.deepEqual(manifest.actions.agentTools, actions.map(action => action.name));
  assert.ok(actions.every(action => action.availability === "local-only"));
  assert.ok(actions.every(action => !action.description.includes("TODO")));
});

test("front agent can call the state reader through the runtime", async () => {
  const { model, result } = await runFrontAgentRead(registry, "cost_cutter", "get_analysis_state");
  assert.ok(model.toolNames(0).includes("website_get_analysis_state"));
  assert.equal(model.toolResults(1)[0].status, "succeeded");
  assert.match(result.text, /read the current page state/i);
});

test("trace analysis and comparison return measurements without raw trace content", async () => {
  const secretTrace = {
    trace_name: "PRIVATE_TRACE_NAME",
    steps: [{
      step_name: "PRIVATE_STEP_NAME",
      input_tokens: 120,
      output_tokens: 45,
      latency_ms: 67,
      input_payload: "PRIVATE_PROMPT_CONTENT"
    }]
  };
  document.getElementById("trace-json").value = JSON.stringify(secretTrace);
  const analysis = await invoke("analyze_current_trace");
  assert.equal(analysis.status, "succeeded", analysis.error);
  assert.equal(analysis.result.ok, true);
  assert.equal(analysis.result.state.analysis.totalTokens.value, 165);
  assert.doesNotMatch(JSON.stringify(analysis.result), /PRIVATE_(TRACE_NAME|STEP_NAME|PROMPT_CONTENT)/);

  document.getElementById("original-json").value = JSON.stringify(secretTrace);
  document.getElementById("optimized-json").value = JSON.stringify({
    ...secretTrace,
    trace_name: "PRIVATE_OPTIMIZED_TRACE",
    steps: [{ ...secretTrace.steps[0], input_tokens: 80, output_tokens: 25 }]
  });
  const comparison = await invoke("compare_current_traces");
  assert.equal(comparison.status, "succeeded");
  assert.equal(comparison.result.ok, true);
  assert.equal(comparison.result.state.comparison.originalMetrics[0].value, 165);
  assert.doesNotMatch(JSON.stringify(comparison.result), /PRIVATE_(TRACE_NAME|OPTIMIZED_TRACE|STEP_NAME|PROMPT_CONTENT)/);
});
