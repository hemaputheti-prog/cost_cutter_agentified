const normalizedKey = key => String(key).toLowerCase().replace(/[^a-z0-9]/g, "");

function lookup(object, aliases) {
  if (!object || typeof object !== "object" || Array.isArray(object)) return undefined;
  const entries = new Map(Object.keys(object).map(key => [normalizedKey(key), object[key]]));
  for (const alias of aliases) {
    const key = normalizedKey(alias);
    if (entries.has(key) && entries.get(key) != null) return { key, value: entries.get(key) };
  }
  return undefined;
}

function findField(objects, aliases) {
  for (const object of objects) {
    const result = lookup(object, aliases);
    if (result) return result;
  }
  return undefined;
}

export function finiteNonNegative(value) {
  if (typeof value === "string" && value.trim() === "") return null;
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function timestamp(value) {
  if (typeof value === "number" || (typeof value === "string" && /^\d{10,13}$/.test(value.trim()))) {
    const number = Number(value);
    if (!Number.isFinite(number)) return null;
    return number < 1e11 ? number * 1000 : number;
  }
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatTimestamp(value) {
  if (value == null) return "—";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "medium" }).format(new Date(value));
}

function stringifyPayload(value) {
  if (value == null) return null;
  if (typeof value === "string") return value.trim();
  return JSON.stringify(value);
}

export function locateSteps(root) {
  if (Array.isArray(root)) return root;
  const directKeys = ["steps", "events", "spans", "operations", "calls", "records", "logs", "invocations", "trace"];
  const nestedKeys = ["trace", "data", "result", "execution", "workflow", "response", "payload"];
  const visited = new Set();
  function search(value, depth) {
    if (!value || typeof value !== "object" || depth > 6 || visited.has(value)) return null;
    visited.add(value);
    if (Array.isArray(value)) {
      return value.length && value.some(item => item && typeof item === "object") ? value : null;
    }
    for (const key of directKeys) {
      const candidate = lookup(value, [key]);
      if (candidate && Array.isArray(candidate.value)) {
        if (!candidate.value.length || candidate.value.some(item => item && typeof item === "object")) return candidate.value;
      }
    }
    for (const key of nestedKeys) {
      const candidate = lookup(value, [key]);
      if (candidate) {
        const result = search(candidate.value, depth + 1);
        if (result) return result;
      }
    }
    for (const candidate of Object.values(value)) {
      if (candidate && typeof candidate === "object") {
        const result = search(candidate, depth + 1);
        if (result) return result;
      }
    }
    return null;
  }
  return search(root, 0);
}

const INPUT_ALIASES = ["input_tokens", "inputTokens", "prompt_tokens", "prompt_token_count", "input_token_count", "promptTokens"];
const OUTPUT_ALIASES = ["output_tokens", "outputTokens", "completion_tokens", "completion_token_count", "output_token_count", "completionTokens"];
const TOTAL_ALIASES = ["total_tokens", "total_token_count", "totalTokens"];
const DURATION_ALIASES = ["latency_ms", "duration_ms", "elapsed_ms", "execution_time_ms", "time_ms", "latency_seconds", "duration_seconds", "duration_s", "latency", "duration", "elapsed", "execution_time", "time"];
const START_ALIASES = ["started_at", "start_time", "start_timestamp", "start", "timestamp"];
const END_ALIASES = ["ended_at", "finished_at", "end_time", "end_timestamp", "end"];

function normalizeStep(raw, index, root) {
  const nested = ["usage", "token_usage", "tokenUsage", "metrics", "timing", "latency"].map(key => lookup(raw, [key])).filter(Boolean).map(entry => entry.value);
  const objects = [raw, ...nested];
  const inputField = findField(objects, INPUT_ALIASES);
  const outputField = findField(objects, OUTPUT_ALIASES);
  const totalField = findField(objects, TOTAL_ALIASES);
  const durationField = findField(objects, DURATION_ALIASES);
  const inputTokens = inputField ? finiteNonNegative(inputField.value) : null;
  const outputTokens = outputField ? finiteNonNegative(outputField.value) : null;
  const providedTotal = totalField ? finiteNonNegative(totalField.value) : null;
  const totalTokens = providedTotal != null ? providedTotal :
    (inputTokens != null && outputTokens != null ? inputTokens + outputTokens : null);
  let durationMs = durationField ? finiteNonNegative(durationField.value) : null;
  if (durationMs != null && (/seconds$/.test(durationField.key) || /^(duration|latency)s$/.test(durationField.key))) durationMs *= 1000;
  const startField = findField(objects, START_ALIASES);
  const endField = findField(objects, END_ALIASES);
  const startMs = startField ? timestamp(startField.value) : null;
  const endMs = endField ? timestamp(endField.value) : null;
  if (durationMs == null && startMs != null && endMs != null && endMs >= startMs) durationMs = endMs - startMs;
  const nameField = findField(objects, ["step_name", "name", "operation_name", "operation", "action", "label", "id", "step_id"]);
  const typeField = findField(objects, ["step_type", "type", "kind", "category"]);
  const toolField = findField(objects, ["tool_name", "tool", "function_name"]);
  const modelField = findField(objects, ["model_name", "model", "provider_model"]);
  const retryField = findField(objects, ["retry_count", "retries", "retryCount"]);
  const retryFlag = findField(objects, ["is_retry", "retry"]);
  const contextField = findField(objects, ["context_window", "context_window_tokens", "max_context_tokens", "context_limit", "max_tokens"]);
  const rootContextField = findField([root], ["context_window", "context_window_tokens", "max_context_tokens", "context_limit"]);
  let retries = retryField ? finiteNonNegative(retryField.value) : null;
  if (retries == null && retryFlag && typeof retryFlag.value === "boolean") retries = retryFlag.value ? 1 : 0;
  const inputPayloadField = findField(objects, ["input_payload", "input_text", "prompt", "messages", "request", "input", "payload"]);
  const outputPayloadField = findField(objects, ["output_payload", "output_text", "response", "completion", "output"]);
  const schemaField = findField(objects, ["tool_schema", "schema", "tool_description", "description"]);
  const explicitId = findField(objects, ["step_id", "span_id", "event_id", "id"]);
  const name = nameField && (typeof nameField.value === "string" || typeof nameField.value === "number")
    ? String(nameField.value) : `Step ${index + 1}`;
  const type = typeField && typeof typeField.value === "string" ? typeField.value : "";
  const toolName = toolField && typeof toolField.value === "string" ? toolField.value : "";
  const model = modelField && typeof modelField.value === "string" ? modelField.value : "";
  const contextWindow = finiteNonNegative(contextField ? contextField.value : rootContextField && rootContextField.value);
  const inputPayload = inputPayloadField ? stringifyPayload(inputPayloadField.value) : null;
  const outputPayload = outputPayloadField ? stringifyPayload(outputPayloadField.value) : null;
  const schemaText = schemaField ? stringifyPayload(schemaField.value) : null;
  return {
    id: explicitId ? String(explicitId.value) : `${name}-${index + 1}`,
    name, type, toolName, model,
    inputTokens, outputTokens, totalTokens, durationMs, retries,
    startMs, endMs, contextWindow, inputPayload, outputPayload,
    schemaChars: schemaText == null ? 0 : schemaText.length,
    raw
  };
}

export function parseTrace(text) {
  let root;
  try {
    root = JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid JSON: ${error.message}`);
  }
  if (!root || typeof root !== "object") throw new Error("Trace JSON must contain an object or an array of step objects.");
  const stepArray = locateSteps(root);
  if (!stepArray) throw new Error("No supported step array found. Try an array named steps, events, spans, operations, calls, records, or logs.");
  const rawSteps = stepArray.filter(step => step && typeof step === "object" && !Array.isArray(step));
  if (!rawSteps.length) throw new Error("The trace contains no step objects to analyse.");
  const rootNameField = findField([root], ["trace_name", "name", "run_name", "workflow_name", "id"]);
  const traceName = rootNameField && (typeof rootNameField.value === "string" || typeof rootNameField.value === "number")
    ? String(rootNameField.value) : "Untitled trace";
  return { name: traceName, steps: rawSteps.map((step, index) => normalizeStep(step, index, root)), raw: root };
}
