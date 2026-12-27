import { finiteNonNegative, formatTimestamp, locateSteps, parseTrace } from "./parser/traceParser.js";

export const App = (function () {
  "use strict";

  const HISTORY_KEY = "cost-cutter.history.v1";
  const PRICING_KEY = "cost-cutter.pricing.v1";
  const MAX_FILE_BYTES = 5 * 1024 * 1024;
  const HISTORY_LIMIT = 30;
  const charts = {};
  let current = null;
  let currentPricing = { model: "", input: null, output: null };
  let history = [];
  let latestComparison = null;
  let sampleLoaded = false;

  const sampleTrace = {
    trace_name: "Support assistant · demo trace",
    context_window: 8192,
    steps: [
      {
        step_id: "request",
        name: "Prepare request",
        type: "llm",
        model: "Example model",
        input_tokens: 1480,
        output_tokens: 210,
        latency_ms: 490,
        started_at: "2026-01-10T10:00:00.000Z",
        ended_at: "2026-01-10T10:00:00.490Z",
        input_payload: "system: You are a helpful support assistant. Use the knowledge base to answer accurately."
      },
      {
        step_id: "search",
        name: "Search knowledge base",
        type: "tool",
        tool_name: "knowledge_search",
        input_tokens: 1480,
        output_tokens: 340,
        latency_ms: 1210,
        retry_count: 1,
        started_at: "2026-01-10T10:00:00.350Z",
        ended_at: "2026-01-10T10:00:01.560Z",
        input_payload: "system: You are a helpful support assistant. Use the knowledge base to answer accurately.",
        tool_schema: { description: "Searches indexed support articles using the supplied query and returns relevant passages." }
      },
      {
        step_id: "draft",
        name: "Draft response",
        type: "llm",
        model: "Example model",
        input_tokens: 2260,
        output_tokens: 680,
        latency_ms: 870,
        started_at: "2026-01-10T10:00:01.420Z",
        ended_at: "2026-01-10T10:00:02.290Z",
        input_payload: "system: You are a helpful support assistant. Use the knowledge base to answer accurately."
      },
      {
        step_id: "format",
        name: "Format answer",
        type: "llm",
        model: "Example model",
        input_tokens: 2940,
        output_tokens: 190,
        latency_ms: 360,
        started_at: "2026-01-10T10:00:02.180Z",
        ended_at: "2026-01-10T10:00:02.540Z",
        input_payload: "system: You are a helpful support assistant. Use the knowledge base to answer accurately."
      }
    ]
  };

  const $ = (selector, parent) => (parent || document).querySelector(selector);
  const $$ = (selector, parent) => Array.from((parent || document).querySelectorAll(selector));
  const numberFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
  const integerFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
  const escapeHTML = value => String(value == null ? "" : value).replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[character]));
  const formatNumber = value => value == null || !Number.isFinite(value) ? "—" : numberFormat.format(value);
  const formatTokens = value => value == null || !Number.isFinite(value) ? "—" : integerFormat.format(value);
  const formatDuration = value => {
    if (value == null || !Number.isFinite(value)) return "—";
    if (value >= 1000) return `${numberFormat.format(value / 1000)} s`;
    return `${numberFormat.format(value)} ms`;
  };
  const formatCurrency = value => value == null || !Number.isFinite(value)
    ? "—"
    : new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 6 }).format(value);

  function toast(message, kind) {
    let element = $("#app-toast");
    if (!element) {
      element = document.createElement("div");
      element.id = "app-toast";
      element.setAttribute("role", "status");
      document.body.appendChild(element);
    }
    element.className = `app-toast ${kind || "info"}`;
    element.textContent = message;
    element.hidden = false;
    clearTimeout(element.hideTimer);
    element.hideTimer = setTimeout(() => { element.hidden = true; }, 4200);
  }

  function showError(element, message) {
    if (!element) return;
    element.textContent = message;
    element.hidden = !message;
  }

  function getLocalStorage(key, fallback) {
    try {
      const value = localStorage.getItem(key);
      return value == null ? fallback : JSON.parse(value);
    } catch (error) {
      toast(`Could not read browser storage: ${error.message}`, "error");
      return fallback;
    }
  }

  function setLocalStorage(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (error) {
      toast(`Could not save to browser storage: ${error.message}`, "error");
      return false;
    }
  }

  function aggregate(steps, key) {
    const known = steps.filter(step => step[key] != null && Number.isFinite(step[key]));
    return {
      value: known.length ? known.reduce((sum, step) => sum + step[key], 0) : null,
      known: known.length,
      count: steps.length,
      complete: known.length === steps.length && steps.length > 0
    };
  }

  function calculate(parsed, pricing) {
    const steps = parsed.steps;
    const input = aggregate(steps, "inputTokens");
    const output = aggregate(steps, "outputTokens");
    const total = aggregate(steps, "totalTokens");
    const duration = aggregate(steps, "durationMs");
    const retries = aggregate(steps, "retries");
    const toolCalls = steps.filter(step => /tool|function/i.test(step.type) || step.toolName).length;
    const dated = steps.filter(step => step.startMs != null && step.endMs != null && step.endMs >= step.startMs);
    const hasWallClock = dated.length === steps.length && steps.length > 0;
    const wallClockMs = hasWallClock
      ? dated.reduce((latest, step) => Math.max(latest, step.endMs), dated[0].endMs) -
        dated.reduce((earliest, step) => Math.min(earliest, step.startMs), dated[0].startMs)
      : null;
    const durations = steps.filter(step => step.durationMs != null).map(step => step.durationMs);
    const averageDuration = durations.length ? durations.reduce((sum, value) => sum + value, 0) / durations.length : null;
    const slowest = steps.filter(step => step.durationMs != null).sort((a, b) => b.durationMs - a.durationMs)[0] || null;
    const fastest = steps.filter(step => step.durationMs != null).sort((a, b) => a.durationMs - b.durationMs)[0] || null;
    const tokenSteps = steps.filter(step => step.totalTokens != null);
    const highestTokens = tokenSteps.sort((a, b) => b.totalTokens - a.totalTokens)[0] || null;
    const costConfigured = pricing.input != null && pricing.output != null;
    const costComplete = costConfigured && input.complete && output.complete;
    const inputCost = pricing.input != null && input.complete ? input.value / 1e6 * pricing.input : null;
    const outputCost = pricing.output != null && output.complete ? output.value / 1e6 * pricing.output : null;
    const stepCosts = steps.map(step => step.inputTokens != null && step.outputTokens != null && costConfigured
      ? step.inputTokens / 1e6 * pricing.input + step.outputTokens / 1e6 * pricing.output
      : null);
    const highestCostIndex = stepCosts.reduce((best, value, index) =>
      value != null && (best < 0 || value > stepCosts[best]) ? index : best, -1);
    return {
      input, output, total, duration, retries, toolCalls,
      wallClockMs, hasWallClock, averageDuration, slowest, fastest, highestTokens,
      inputCost, outputCost, totalCost: costComplete ? inputCost + outputCost : null,
      costConfigured, costComplete, stepCosts, highestCostIndex
    };
  }

  function measurementText(measurement, formatter) {
    if (!measurement || measurement.value == null) return "—";
    if (measurement.complete) return formatter(measurement.value);
    return `${formatter(measurement.value)}*`;
  }

  function measurementNote(measurement, unit) {
    if (!measurement || measurement.value == null) return "Not provided in trace";
    if (measurement.complete) return unit;
    return `Known values in ${measurement.known}/${measurement.count} steps`;
  }

  function stepContext(step) {
    if (step.contextWindow == null || step.totalTokens == null) return "—";
    const remaining = Math.max(0, step.contextWindow - step.totalTokens);
    const usage = step.contextWindow === 0 ? null : step.totalTokens / step.contextWindow * 100;
    return usage == null ? "—" : `${formatNumber(usage)}% · ${formatTokens(remaining)} left`;
  }

  function createAnalysis(parsed, rawText, fileName, isSample, pricing, id) {
    const analytics = calculate(parsed, pricing);
    return {
      id: id || `analysis-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: fileName || parsed.name || "Untitled trace",
      traceName: parsed.name,
      rawText,
      isSample: !!isSample,
      parsed,
      analytics,
      pricing: { ...pricing },
      createdAt: new Date().toISOString()
    };
  }

  function clearCharts() {
    Object.values(charts).forEach(chart => {
      if (chart && typeof chart.destroy === "function") chart.destroy();
    });
    Object.keys(charts).forEach(key => delete charts[key]);
  }

  function updateActiveTraceBanner() {
    const banner = $("#trace-banner");
    banner.hidden = !current;
    if (!current) return;
    $("#active-trace-name").textContent = current.name + (current.isSample ? " · sample data" : "");
    const a = current.analytics;
    $("#active-trace-meta").textContent = `${current.parsed.steps.length} steps · ${measurementText(a.total, formatTokens)} tokens`;
  }

  function setMetric(id, value, note, title) {
    const element = $(`#${id}`);
    if (element) {
      element.textContent = value;
      if (title) element.title = title;
    }
    const noteElement = element && element.parentElement.querySelector("small");
    if (noteElement && note != null) noteElement.textContent = note;
  }

  function renderOverview() {
    const empty = $("#overview-empty");
    const content = $("#overview-content");
    empty.hidden = !!current;
    content.hidden = !current;
    if (!current) return;
    const a = current.analytics;
    setMetric("metric-total-tokens", measurementText(a.total, formatTokens),
      measurementNote(a.total, "Measured across trace steps"), a.total.complete ? "" : "Partial total: one or more steps have no total or both token counts.");
    setMetric("metric-input-tokens", measurementText(a.input, formatTokens), measurementNote(a.input, "Provided by trace"));
    setMetric("metric-output-tokens", measurementText(a.output, formatTokens), measurementNote(a.output, "Provided by trace"));
    setMetric("metric-latency", measurementText(a.duration, formatDuration), measurementNote(a.duration, "Summed step durations"));
    $("#metric-latency-note").textContent = a.hasWallClock ? `Wall-clock: ${formatDuration(a.wallClockMs)} · overlaps may exist` : measurementNote(a.duration, "Measured step durations");
    setMetric("metric-cost", formatCurrency(a.totalCost), a.totalCost == null ? "Needs complete token counts and both rates" : `Estimated · ${current.pricing.model || "custom rates"}`);
    setMetric("metric-steps", formatTokens(current.parsed.steps.length), a.retries.complete ? `Retries: ${formatTokens(a.retries.value)}` : `Retries: ${a.retries.known ? `${formatTokens(a.retries.value)} known*` : "not provided"}`);
    $("#overview-steps").textContent = formatTokens(current.parsed.steps.length);
    $("#overview-tools").textContent = formatTokens(a.toolCalls);
    $("#overview-retries").textContent = measurementText(a.retries, formatTokens);
    $("#overview-slowest").textContent = a.slowest ? `${a.slowest.name} · ${formatDuration(a.slowest.durationMs)}` : "—";
    $("#overview-average").textContent = a.averageDuration == null ? "—" : formatDuration(a.averageDuration);
  }

  function setEmptyState(emptyId, contentId) {
    $(emptyId).hidden = !!current;
    $(contentId).hidden = !current;
    return !!current;
  }

  function renderTokenPage() {
    if (!setEmptyState("#tokens-empty", "#tokens-content")) return;
    const { steps } = current.parsed;
    const a = current.analytics;
    $("#token-total").textContent = measurementText(a.total, formatTokens);
    $("#token-input").textContent = measurementText(a.input, formatTokens);
    $("#token-output").textContent = measurementText(a.output, formatTokens);
    $("#token-average").textContent = a.total.complete ? formatTokens(a.total.value / steps.length) : "—";
    $("#token-highest").textContent = a.highestTokens ? `Highest token-consuming step: ${a.highestTokens.name} (${formatTokens(a.highestTokens.totalTokens)})` : "Highest token-consuming step: unavailable";
    $("#token-table").innerHTML = steps.map(step => `<tr>
      <td>${escapeHTML(step.name)}</td><td>${escapeHTML(step.toolName || step.type || step.model || "—")}</td>
      <td>${formatTokens(step.inputTokens)}</td><td>${formatTokens(step.outputTokens)}</td><td>${formatTokens(step.totalTokens)}</td>
      <td>${escapeHTML(stepContext(step))}</td></tr>`).join("");
  }

  function renderLatencyPage() {
    if (!setEmptyState("#latency-empty", "#latency-content")) return;
    const { steps } = current.parsed;
    const a = current.analytics;
    $("#latency-sum").textContent = measurementText(a.duration, formatDuration);
    $("#latency-wall").textContent = a.hasWallClock ? formatDuration(a.wallClockMs) : "—";
    $("#wall-note").textContent = a.hasWallClock ? "From earliest start to latest end; may include idle time" : "Requires start and end timestamps for every step";
    $("#latency-average").textContent = a.averageDuration == null ? "—" : formatDuration(a.averageDuration);
    $("#latency-slowest").textContent = a.slowest ? `${a.slowest.name} · ${formatDuration(a.slowest.durationMs)}` : "—";
    $("#timeline-note").textContent = steps.every(step => step.startMs != null) ? "Ordered by supplied start timestamps; overlaps are preserved." : "Timestamps unavailable for some steps; trace order is shown.";
    const ordered = steps.every(step => step.startMs != null) ? steps.slice().sort((x, y) => x.startMs - y.startMs) : steps;
    $("#execution-timeline").innerHTML = ordered.map((step, index) => `<div class="timeline-item"><span class="timeline-marker"></span><div class="timeline-body"><b>${escapeHTML(step.name)}</b><small>${step.startMs == null ? `Trace order ${index + 1}` : escapeHTML(formatTimestamp(step.startMs))}${step.endMs == null ? "" : ` → ${escapeHTML(formatTimestamp(step.endMs))}`}</small></div><span class="timeline-duration">${formatDuration(step.durationMs)}</span></div>`).join("");
    $("#latency-table").innerHTML = steps.map(step => {
      const share = step.durationMs != null && a.duration.value != null && a.duration.value > 0
        ? `${formatNumber(step.durationMs / a.duration.value * 100)}%` : "—";
      return `<tr><td>${escapeHTML(step.name)}</td><td>${formatDuration(step.durationMs)}</td><td>${share}</td><td>${escapeHTML(formatTimestamp(step.startMs))}</td><td>${escapeHTML(formatTimestamp(step.endMs))}</td></tr>`;
    }).join("");
  }

  function renderCostPage() {
    if (!setEmptyState("#cost-empty", "#cost-content")) return;
    const a = current.analytics;
    $("#cost-total").textContent = formatCurrency(a.totalCost);
    $("#cost-model-note").textContent = a.totalCost == null
      ? (!a.costConfigured ? "Configure both rates to calculate an estimate." : "Complete input and output token measurements are required.")
      : `Estimated using ${current.pricing.model || "custom rates"} · not actual billing`;
    $("#cost-input").textContent = formatCurrency(a.inputCost);
    $("#cost-output").textContent = formatCurrency(a.outputCost);
    $("#cost-highest").textContent = a.highestCostIndex < 0 ? "—" : `${current.parsed.steps[a.highestCostIndex].name} · ${formatCurrency(a.stepCosts[a.highestCostIndex])}`;
    $("#cost-table").innerHTML = current.parsed.steps.map((step, index) => `<tr>
      <td>${escapeHTML(step.name)}</td><td>${formatTokens(step.inputTokens)}</td><td>${formatTokens(step.outputTokens)}</td>
      <td>${formatCurrency(a.stepCosts[index])}</td></tr>`).join("");
  }

  function optimizationInsights(parsed, analytics) {
    const steps = parsed.steps;
    const insights = [];
    const repeated = new Map();
    for (const step of steps) {
      if (!step.inputPayload) continue;
      repeated.set(step.inputPayload, [...(repeated.get(step.inputPayload) || []), step]);
    }
    const repeatedSteps = Array.from(repeated.values()).filter(group => group.length > 1).flat();
    if (repeatedSteps.length) {
      const names = [...new Set(repeatedSteps.map(step => step.name))];
      insights.push({
        type: "REPEATED CONTEXT",
        title: "Matching input payload appears in multiple steps",
        affected: names.join(", "),
        explanation: `The same supplied input payload appears in ${repeatedSteps.length} steps. This may be intentional context reuse; inspect whether each repetition is needed.`,
        action: "Review prompt construction and consider referencing shared context rather than resending it, if your workflow allows.",
        impact: null
      });
    }
    const largeSchemas = steps.filter(step => step.schemaChars >= 3000);
    if (largeSchemas.length) {
      insights.push({
        type: "LARGE TOOL DESCRIPTION",
        title: "A tool schema or description is unusually long",
        affected: largeSchemas.map(step => step.name).join(", "),
        explanation: `Schema/description data is at least 3,000 characters in ${largeSchemas.length} step(s). Character length is not an exact token count.`,
        action: "Review whether the tool schema can be made more concise without removing required fields.",
        impact: null
      });
    }
    function addOutlier(key, title, type, description, action) {
      const available = steps.filter(step => step[key] != null);
      if (available.length < 2) return;
      const sorted = available.map(step => step[key]).sort((a, b) => a - b);
      const median = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
      const minimum = key === "durationMs" ? 0 : 1000;
      const outliers = available.filter(step => step[key] > 0 && step[key] >= Math.max(minimum, median * 2));
      if (!outliers.length) return;
      insights.push({
        type,
        title,
        affected: outliers.map(step => `${step.name} (${key === "durationMs" ? formatDuration(step[key]) : `${formatTokens(step[key])} tokens`})`).join(", "),
        explanation: description,
        action,
        impact: key === "inputTokens" || key === "outputTokens"
          ? `${formatTokens(outliers.reduce((sum, step) => sum + step[key], 0))} measured tokens in affected steps; this is not a guaranteed saving.`
          : null
      });
    }
    addOutlier("inputTokens", "Some steps use substantially more input tokens", "HIGH INPUT USAGE",
      "These steps are at least twice the median available input-token count and at least 1,000 tokens.",
      "Inspect the prompt, context window, retrieved content, and conversation history sent to these steps.");
    addOutlier("outputTokens", "Some steps produce substantially more output tokens", "LARGE OUTPUT",
      "These steps are at least twice the median available output-token count and at least 1,000 tokens.",
      "Check whether output length limits or a more focused response format fit your use case.");
    const retries = steps.filter(step => step.retries != null && step.retries > 0);
    if (retries.length) {
      insights.push({
        type: "RETRIES RECORDED",
        title: "One or more steps recorded retries",
        affected: retries.map(step => `${step.name} (${formatTokens(step.retries)})`).join(", "),
        explanation: `${formatTokens(retries.reduce((sum, step) => sum + step.retries, 0))} retries are explicitly recorded in the trace.`,
        action: "Review retry causes, retry limits, and whether failures are transient or input-related.",
        impact: null
      });
    }
    addOutlier("durationMs", "A step is substantially slower than the others", "LATENCY BOTTLENECK",
      "The duration is at least twice the median available step duration.",
      "Inspect provider latency, tool execution, and network timing for the affected step.");
    if (analytics.total.complete && analytics.total.value > 0 && analytics.highestTokens &&
        analytics.highestTokens.totalTokens / analytics.total.value >= .5) {
      insights.push({
        type: "TOKEN CONCENTRATION",
        title: "One step accounts for at least half of measured tokens",
        affected: analytics.highestTokens.name,
        explanation: `${formatTokens(analytics.highestTokens.totalTokens)} of ${formatTokens(analytics.total.value)} measured tokens are in this step.`,
        action: "Review whether this step needs the full context and whether its task can be scoped more narrowly.",
        impact: "Measured concentration only; no savings are assumed."
      });
    }
    const repeatedOps = new Map();
    for (const step of steps) {
      if (step.name && step.inputPayload) {
        const key = `${step.name}\u0000${step.inputPayload}`;
        repeatedOps.set(key, (repeatedOps.get(key) || 0) + 1);
      }
    }
    const duplicateCount = Array.from(repeatedOps.values()).filter(count => count > 1).reduce((sum, count) => sum + count - 1, 0);
    if (duplicateCount) {
      insights.push({
        type: "REPEATED OPERATIONS",
        title: "Same named operation and input recur",
        affected: `${duplicateCount} repeated occurrence(s)`,
        explanation: "Matching operation names and input payloads appear more than once; repetition may be expected in a multi-step flow.",
        action: "Check whether these operations need to run again or whether a cached result can be reused.",
        impact: null
      });
    }
    return insights;
  }

  function renderInsightsPage() {
    if (!setEmptyState("#insights-empty", "#insights-content")) return;
    const insights = optimizationInsights(current.parsed, current.analytics);
    $("#insight-count").textContent = `${insights.length} potential signal${insights.length === 1 ? "" : "s"}`;
    $("#insight-list").innerHTML = insights.length ? insights.map(insight => `<article class="insight-card">
      <span class="insight-type">${escapeHTML(insight.type)}</span><h3>${escapeHTML(insight.title)}</h3>
      <p><b>Affected:</b> ${escapeHTML(insight.affected)}</p><p>${escapeHTML(insight.explanation)}</p>
      <p class="insight-action"><b>Manual check:</b> ${escapeHTML(insight.action)}</p>
      ${insight.impact ? `<span class="insight-impact">${escapeHTML(insight.impact)}</span>` : ""}
    </article>`).join("") : `<div class="panel"><p class="table-muted">No rule-based signals were found in the available measurements. Missing data cannot be assessed.</p></div>`;
  }

  function chartOptions(title) {
    return {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { labels: { color: "#aab7cb", boxWidth: 8, boxHeight: 8, usePointStyle: true, font: { size: 13 } } },
        tooltip: { backgroundColor: "#0b1220", borderColor: "#33425e", borderWidth: 1, titleColor: "#e7eef9", bodyColor: "#c1cde0", padding: 10 },
        title: { display: false, text: title }
      },
      scales: {
        x: { ticks: { color: "#8795ab", font: { size: 12 }, maxRotation: 35, minRotation: 0 }, grid: { display: false }, border: { color: "#2b374d" } },
        y: { beginAtZero: true, ticks: { color: "#8795ab", font: { size: 12 } }, grid: { color: "rgba(135, 149, 171, .12)" }, border: { display: false } }
      }
    };
  }

  function fallbackChart(canvas, labels, datasets) {
    const context = canvas.getContext("2d");
    const ratio = window.devicePixelRatio || 1;
    const width = canvas.clientWidth || 500;
    const height = canvas.clientHeight || 200;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    context.scale(ratio, ratio);
    context.clearRect(0, 0, width, height);
    const values = datasets.flatMap(dataset => dataset.data.filter(value => value != null));
    const maximum = Math.max(1, ...values);
    const left = 34, right = 8, top = 12, bottom = 29;
    const graphHeight = height - top - bottom, graphWidth = width - left - right;
    context.font = "11px DM Sans, sans-serif";
    context.fillStyle = "#8795ab";
    context.strokeStyle = "rgba(135,149,171,.15)";
    for (let i = 0; i <= 3; i++) {
      const y = top + graphHeight * i / 3;
      context.beginPath(); context.moveTo(left, y); context.lineTo(width - right, y); context.stroke();
    }
    const groupWidth = graphWidth / Math.max(1, labels.length);
    const barWidth = Math.min(18, groupWidth / (datasets.length + 1));
    labels.forEach((label, index) => {
      datasets.forEach((dataset, groupIndex) => {
        const value = dataset.data[index];
        if (value == null) return;
        const barHeight = value / maximum * graphHeight;
        context.fillStyle = dataset.backgroundColor;
        context.fillRect(left + groupWidth * index + groupWidth / 2 - (datasets.length * barWidth) / 2 + groupIndex * barWidth, top + graphHeight - barHeight, barWidth - 2, barHeight);
      });
      context.save();
      context.translate(left + groupWidth * index + groupWidth / 2, height - 9);
      context.rotate(-.25);
      context.textAlign = "center";
      context.fillText(String(label).slice(0, 16), 0, 0);
      context.restore();
    });
  }

  function drawChart(id, type, data, options) {
    const canvas = $(`#${id}`);
    if (!canvas || !data) return;
    if (charts[id]) {
      charts[id].destroy();
      delete charts[id];
    }
    const fallback = () => fallbackChart(canvas, data.labels || [], data.datasets || []);
    if (typeof Chart === "undefined") {
      fallback();
      return;
    }
    charts[id] = new Chart(canvas.getContext("2d"), {
      type, data,
      options: Object.assign(chartOptions(id), options || {})
    });
  }

  function chartSteps() {
    return current ? current.parsed.steps : [];
  }

  function renderOverviewCharts() {
    if (!current) return;
    const steps = chartSteps();
    const labels = steps.map(step => step.name);
    drawChart("overview-token-chart", "bar", {
      labels,
      datasets: [
        { label: "Input", data: steps.map(step => step.inputTokens), backgroundColor: "#628cff", borderRadius: 3 },
        { label: "Output", data: steps.map(step => step.outputTokens), backgroundColor: "#48cada", borderRadius: 3 }
      ]
    }, { plugins: { legend: { position: "bottom", labels: { color: "#aab7cb", boxWidth: 8, boxHeight: 8, usePointStyle: true, font: { size: 13 } } } } });
    drawChart("overview-latency-chart", "bar", {
      labels,
      datasets: [{ label: "Duration (ms)", data: steps.map(step => step.durationMs), backgroundColor: "#a58aff", borderRadius: 3 }]
    });
    const inputValue = current.analytics.input.complete ? current.analytics.input.value : null;
    const outputValue = current.analytics.output.complete ? current.analytics.output.value : null;
    const distributionLabels = [];
    const distributionData = [];
    const distributionColors = [];
    if (inputValue != null) { distributionLabels.push("Input"); distributionData.push(inputValue); distributionColors.push("#628cff"); }
    if (outputValue != null) { distributionLabels.push("Output"); distributionData.push(outputValue); distributionColors.push("#48cada"); }
    if (distributionLabels.length && distributionData.some(value => value > 0)) {
      drawChart("distribution-chart", "doughnut", {
        labels: distributionLabels,
        datasets: [{ data: distributionData, backgroundColor: distributionColors, borderColor: "#111a2a", borderWidth: 3, hoverOffset: 5 }]
      }, { cutout: "69%", plugins: { legend: { display: false } } });
      $("#distribution-legend").innerHTML = distributionLabels.map((label, index) => `<span><i style="background:${distributionColors[index]}"></i>${label}: ${formatTokens(distributionData[index])}</span>`).join("");
    } else {
      drawChart("distribution-chart", "doughnut", { labels: ["No complete measurements"], datasets: [{ data: [1], backgroundColor: ["#34425b"], borderWidth: 0 }] }, { cutout: "69%", plugins: { legend: { display: false }, tooltip: { enabled: false } } });
      $("#distribution-legend").textContent = "Complete input and output measurements required";
    }
  }

  function renderTokenChart() {
    if (!current) return;
    const mode = $("#token-chart-mode").value;
    const steps = current.parsed.steps;
    const datasets = [];
    if (mode === "both" || mode === "input") datasets.push({ label: "Input tokens", data: steps.map(step => step.inputTokens), backgroundColor: "#628cff", borderRadius: 3 });
    if (mode === "both" || mode === "output") datasets.push({ label: "Output tokens", data: steps.map(step => step.outputTokens), backgroundColor: "#48cada", borderRadius: 3 });
    if (mode === "total") datasets.push({ label: "Total tokens", data: steps.map(step => step.totalTokens), backgroundColor: "#a58aff", borderRadius: 3 });
    drawChart("token-detail-chart", "bar", { labels: steps.map(step => step.name), datasets });
  }

  function renderLatencyChart() {
    if (!current) return;
    const steps = current.parsed.steps;
    drawChart("latency-detail-chart", "bar", {
      labels: steps.map(step => step.name),
      datasets: [{ label: "Duration (ms)", data: steps.map(step => step.durationMs), backgroundColor: steps.map(step => step === current.analytics.slowest ? "#f1a35b" : "#a58aff"), borderRadius: 3 }]
    });
  }

  function renderChartsForPage(page) {
    if (!current) return;
    if (page === "overview") renderOverviewCharts();
    if (page === "tokens") renderTokenChart();
    if (page === "latency") renderLatencyChart();
  }

  function renderAllPages() {
    renderOverview();
    renderTokenPage();
    renderLatencyPage();
    renderCostPage();
    renderInsightsPage();
    updateActiveTraceBanner();
    const activePage = $(".app-page.active");
    if (activePage) renderChartsForPage(activePage.id.replace("page-", ""));
  }

  function navigate(page, scrollToWorkspace) {
    const target = $(`#page-${page}`);
    if (!target) return;
    $$(".app-page").forEach(section => section.classList.toggle("active", section === target));
    $$(".side-link").forEach(button => button.classList.toggle("active", button.dataset.page === page));
    $("#sidebar").classList.remove("open");
    if (scrollToWorkspace) $("#profiler").scrollIntoView({ behavior: "smooth", block: "start" });
    renderChartsForPage(page);
    if (page === "history") renderHistory();
  }

  function setJsonPreview(text) {
    const preview = $("#preview-content");
    const summary = $("#preview-summary");
    try {
      const parsed = JSON.parse(text);
      const formatted = JSON.stringify(parsed, null, 2);
      preview.textContent = formatted.length > 5000 ? `${formatted.slice(0, 5000)}\n… preview truncated` : formatted;
      const steps = locateSteps(parsed);
      summary.textContent = steps ? `${steps.length} row(s) found · formatted preview` : "JSON is valid; no supported step array found yet";
    } catch (_) {
      preview.textContent = "Valid JSON will appear here in a formatted preview.";
      summary.textContent = "Waiting for valid JSON";
    }
  }

  function validateInput(updatePreview) {
    const text = $("#trace-json").value;
    const status = $("#validation-status");
    const error = $("#trace-error");
    try {
      const parsed = parseTrace(text);
      status.textContent = `Valid trace · ${parsed.steps.length} step(s)`;
      status.className = "valid";
      showError(error, "");
      if (updatePreview) setJsonPreview(text);
      return parsed;
    } catch (failure) {
      status.textContent = failure.message.startsWith("Invalid JSON") ? "Invalid JSON" : "Trace needs attention";
      status.className = "invalid";
      showError(error, failure.message);
      if (updatePreview) setJsonPreview(text);
      return null;
    }
  }

  function saveAnalysisRecord(analysis) {
    const record = {
      id: analysis.id,
      name: analysis.name,
      traceName: analysis.traceName,
      rawText: analysis.rawText,
      isSample: analysis.isSample,
      createdAt: analysis.createdAt,
      pricing: analysis.pricing,
      totalTokens: analysis.analytics.total.complete ? analysis.analytics.total.value : null,
      totalLatency: analysis.analytics.duration.complete ? analysis.analytics.duration.value : null,
      totalCost: analysis.analytics.totalCost,
      steps: analysis.parsed.steps.length
    };
    history = [record, ...history.filter(item => item.id !== analysis.id)].slice(0, HISTORY_LIMIT);
    if (setLocalStorage(HISTORY_KEY, history)) {
      updateHistoryCount();
      renderHistory();
    }
  }

  function analyzeInput(text, name, isSample) {
    let parsed;
    try {
      parsed = parseTrace(text);
    } catch (error) {
      showError($("#trace-error"), error.message);
      $("#validation-status").textContent = "Trace needs attention";
      $("#validation-status").className = "invalid";
      return false;
    }
    current = createAnalysis(parsed, text, name || parsed.name, isSample, currentPricing);
    renderAllPages();
    saveAnalysisRecord(current);
    showError($("#trace-error"), "");
    $("#validation-status").textContent = `Analysis ready · ${parsed.steps.length} step(s)`;
    $("#validation-status").className = "valid";
    toast(`${parsed.steps.length} trace step(s) analysed from supplied data.`, "success");
    navigate("overview", true);
    return true;
  }

  function currentAnalysisState() {
    if (!current) return null;
    const analytics = current.analytics;
    const insights = optimizationInsights(current.parsed, analytics).map(insight => ({
      type: insight.type,
      title: insight.title,
      explanation: insight.explanation,
      action: insight.action,
      impact: insight.impact
    }));
    return {
      steps: current.parsed.steps.length,
      inputTokens: analytics.input,
      outputTokens: analytics.output,
      totalTokens: analytics.total,
      durationMs: analytics.duration,
      wallClockMs: analytics.wallClockMs,
      averageDurationMs: analytics.averageDuration,
      retries: analytics.retries,
      toolCalls: analytics.toolCalls,
      estimatedCost: analytics.totalCost,
      costConfigured: analytics.costConfigured,
      insights
    };
  }

  function agentState() {
    const comparison = latestComparison ? {
      originalMetrics: latestComparison.metricsA.map(({ label, value }) => ({ label, value })),
      optimizedMetrics: latestComparison.metricsB.map(({ label, value }) => ({ label, value }))
    } : null;
    return {
      hasTraceInput: Boolean($("#trace-json").value.trim()),
      hasComparisonInputs: Boolean($("#original-json").value.trim() && $("#optimized-json").value.trim()),
      analysis: currentAnalysisState(),
      comparison
    };
  }

  function analyzeCurrentTrace() {
    const text = $("#trace-json").value;
    if (!text.trim()) return { ok: false, reason: "Paste or upload a trace in the Trace analyser before asking me to analyse it." };
    if (!analyzeInput(text, null, sampleLoaded)) {
      return { ok: false, reason: $("#trace-error").textContent || "The supplied trace could not be analysed." };
    }
    return { ok: true, state: agentState() };
  }

  function compareCurrentTraces() {
    const result = runComparison();
    if (!result.ok) return result;
    return { ok: true, state: agentState() };
  }

  function loadSample() {
    const text = JSON.stringify(sampleTrace, null, 2);
    sampleLoaded = true;
    $("#trace-file").value = "";
    $("#trace-json").value = text;
    setJsonPreview(text);
    $("#validation-status").textContent = "Sample trace loaded · demo measurements";
    $("#validation-status").className = "valid";
    showError($("#trace-error"), "");
    navigate("analyze", true);
  }

  async function readTraceFile(file, textarea, nameTarget) {
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      toast("That JSON file exceeds the 5 MB limit.", "error");
      return;
    }
    if (!file.name.toLowerCase().endsWith(".json") && file.type !== "application/json") {
      toast("Choose a JSON file to continue.", "error");
      return;
    }
    try {
      const text = await file.text();
      sampleLoaded = false;
      textarea.value = text;
      if (nameTarget) nameTarget.value = file.name;
      if (textarea.id === "trace-json") {
        setJsonPreview(text);
        validateInput(false);
      }
      toast(`Loaded ${file.name}. Validate and analyse when ready.`, "success");
    } catch (error) {
      toast(`Could not read file: ${error.message}`, "error");
    }
  }

  function loadSavedPricing() {
    const stored = getLocalStorage(PRICING_KEY, null);
    if (!stored || typeof stored !== "object") return;
    currentPricing = {
      model: typeof stored.model === "string" ? stored.model : "",
      input: finiteNonNegative(stored.input),
      output: finiteNonNegative(stored.output)
    };
    $("#price-model").value = currentPricing.model;
    $("#input-price").value = currentPricing.input == null ? "" : currentPricing.input;
    $("#output-price").value = currentPricing.output == null ? "" : currentPricing.output;
    $("#compare-input-price").value = currentPricing.input == null ? "" : currentPricing.input;
    $("#compare-output-price").value = currentPricing.output == null ? "" : currentPricing.output;
  }

  function savePricing() {
    const model = $("#price-model").value.trim();
    const input = $("#input-price").value.trim() === "" ? null : finiteNonNegative($("#input-price").value);
    const output = $("#output-price").value.trim() === "" ? null : finiteNonNegative($("#output-price").value);
    if ($("#input-price").value.trim() !== "" && input == null || $("#output-price").value.trim() !== "" && output == null) {
      toast("Pricing rates must be valid non-negative numbers.", "error");
      return;
    }
    currentPricing = { model, input, output };
    if (!setLocalStorage(PRICING_KEY, currentPricing)) return;
    $("#compare-input-price").value = input == null ? "" : input;
    $("#compare-output-price").value = output == null ? "" : output;
    if (current) {
      current.pricing = { ...currentPricing };
      current.analytics = calculate(current.parsed, currentPricing);
      saveAnalysisRecord(current);
      renderAllPages();
    }
    toast("Pricing settings saved in this browser.", "success");
  }

  function updateHistoryCount() {
    $("#history-count").textContent = String(history.length);
  }

  function renderHistory() {
    const empty = $("#history-empty");
    const panel = $("#history-panel");
    if (!history.length) {
      empty.hidden = false;
      panel.hidden = true;
      return;
    }
    empty.hidden = true;
    panel.hidden = false;
    $("#history-table").innerHTML = history.map(record => `<tr>
      <td><span class="table-pill">${escapeHTML(record.isSample ? "SAMPLE" : "ANALYSIS")}</span></td>
      <td>${escapeHTML(record.name || record.traceName || "Untitled trace")}</td>
      <td>${escapeHTML(new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(record.createdAt)))}</td>
      <td>${formatTokens(record.totalTokens)}</td><td>${formatDuration(record.totalLatency)}</td><td>${formatCurrency(record.totalCost)}</td>
      <td><button class="table-action" data-history-action="open" data-id="${escapeHTML(record.id)}">Open</button><button class="table-action" data-history-action="compare" data-id="${escapeHTML(record.id)}">Compare</button><button class="table-action danger" data-history-action="delete" data-id="${escapeHTML(record.id)}">Delete</button></td>
    </tr>`).join("");
  }

  function reopenHistory(record) {
    if (!record || typeof record.rawText !== "string") {
      toast("This history item does not contain a readable trace.", "error");
      return;
    }
    currentPricing = record.pricing || currentPricing;
    const parsed = parseTrace(record.rawText);
    current = createAnalysis(parsed, record.rawText, record.name, record.isSample, currentPricing, record.id);
    renderAllPages();
    navigate("overview", true);
    toast(`Reopened ${record.name || "saved trace"}.`, "success");
  }

  function compareHistory(record) {
    if (!record || !current || !record.rawText) {
      toast("Analyse a trace first, then select another saved analysis to compare.", "error");
      return;
    }
    $("#original-json").value = record.rawText;
    $("#optimized-json").value = current.rawText;
    navigate("compare", true);
    toast("Loaded the saved and current traces into the comparison form.", "success");
  }

  function deleteHistoryItem(id) {
    history = history.filter(record => record.id !== id);
    if (setLocalStorage(HISTORY_KEY, history)) {
      updateHistoryCount();
      renderHistory();
      toast("Analysis removed from local history.", "success");
    }
  }

  function clearHistory() {
    if (!history.length) return;
    if (!window.confirm("Delete all saved analysis history from this browser?")) return;
    history = [];
    if (setLocalStorage(HISTORY_KEY, history)) {
      updateHistoryCount();
      renderHistory();
      toast("Analysis history cleared.", "success");
    }
  }

  function reportBarChart(title, rows, series) {
    const rowHeight = 30;
    const height = Math.max(70, 34 + rows.length * rowHeight);
    const width = 930;
    const labelWidth = 190;
    const plotWidth = 690;
    const values = rows.flatMap(row => row.values).filter(value => value != null && Number.isFinite(value));
    const maximum = Math.max(1, values.reduce((largest, value) => Math.max(largest, value), 0));
    let body = "";
    rows.forEach((row, rowIndex) => {
      const y = 20 + rowIndex * rowHeight;
      const label = row.label.length > 25 ? `${row.label.slice(0, 22)}…` : row.label;
      body += `<text x="4" y="${y + 11}" fill="#aab7cb" font-size="12">${escapeHTML(label)}</text>`;
      row.values.forEach((value, seriesIndex) => {
        const barY = y + seriesIndex * 10;
        if (value == null) {
          body += `<text x="${labelWidth}" y="${barY + 8}" fill="#77869c" font-size="11">not provided</text>`;
          return;
        }
        const barWidth = value === 0 ? 1 : Math.max(2, value / maximum * plotWidth);
        body += `<rect x="${labelWidth}" y="${barY}" width="${barWidth.toFixed(1)}" height="7" rx="3" fill="${series[seriesIndex].color}"></rect><text x="${Math.min(width - 35, labelWidth + barWidth + 7).toFixed(1)}" y="${barY + 7}" fill="#d6dfed" font-size="10">${formatNumber(value)}</text>`;
      });
    });
    const legend = series.map((item, index) => `<g transform="translate(${labelWidth + index * 130},${height - 4})"><rect width="8" height="8" rx="2" fill="${item.color}"></rect><text x="13" y="8" fill="#aab7cb" font-size="11">${escapeHTML(item.label)}</text></g>`).join("");
    return `<svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHTML(title)}"><title>${escapeHTML(title)}</title>${body}${legend}</svg>`;
  }

  function comparisonReportSection(comparison) {
    const rows = comparison.metricsA.map((metric, index) => ({
      label: metric.label,
      values: [metric.value, comparison.metricsB[index].value]
    }));
    const chart = reportBarChart("Original and optimized trace metric comparison", rows, [
      { label: "Original", color: "#628cff" }, { label: "Optimized", color: "#53d6a0" }
    ]);
    const metricRows = comparison.metricsA.map((metric, index) => {
      const next = comparison.metricsB[index];
      const change = compareChange(metric.value, next.value);
      return `<tr><td>${escapeHTML(metric.label)}</td><td>${escapeHTML(metric.format(metric.value))}</td><td>${escapeHTML(next.format(next.value))}</td><td>${escapeHTML(change.text)}</td></tr>`;
    }).join("");
    const stepRows = compareSteps(comparison.original, comparison.optimized).map(entry => `<tr><td>${escapeHTML(entry.name)}</td><td>${formatTokens(entry.original && entry.original.totalTokens)}</td><td>${formatTokens(entry.optimized && entry.optimized.totalTokens)}</td><td>${formatDuration(entry.original && entry.original.durationMs)}</td><td>${formatDuration(entry.optimized && entry.optimized.durationMs)}</td></tr>`).join("");
    return `<h2>Latest before-and-after comparison</h2><p>Original: ${escapeHTML(comparison.originalName)} · Optimized: ${escapeHTML(comparison.optimizedName)}. Reduced resource use does not establish equivalent output quality.</p><div class="chart-wrap">${chart}</div><table><thead><tr><th>Metric</th><th>Original</th><th>Optimized</th><th>Change</th></tr></thead><tbody>${metricRows}</tbody></table><h3>Step-by-step comparison</h3><table><thead><tr><th>Step</th><th>Original tokens</th><th>Optimized tokens</th><th>Original duration</th><th>Optimized duration</th></tr></thead><tbody>${stepRows}</tbody></table>`;
  }

  function reportDocument(analysis) {
    const { steps } = analysis.parsed;
    const a = analysis.analytics;
    const insights = optimizationInsights(analysis.parsed, a);
    const tokenRows = steps.map(step => `<tr><td>${escapeHTML(step.name)}</td><td>${escapeHTML(step.type || "—")}</td><td>${formatTokens(step.inputTokens)}</td><td>${formatTokens(step.outputTokens)}</td><td>${formatTokens(step.totalTokens)}</td></tr>`).join("");
    const latencyRows = steps.map(step => `<tr><td>${escapeHTML(step.name)}</td><td>${formatDuration(step.durationMs)}</td><td>${step.durationMs != null && a.duration.value > 0 ? `${formatNumber(step.durationMs / a.duration.value * 100)}%` : "—"}</td></tr>`).join("");
    const costRows = steps.map((step, index) => `<tr><td>${escapeHTML(step.name)}</td><td>${formatTokens(step.inputTokens)}</td><td>${formatTokens(step.outputTokens)}</td><td>${formatCurrency(a.stepCosts[index])}</td></tr>`).join("");
    const insightList = insights.length ? insights.map(item => `<article><small>${escapeHTML(item.type)}</small><h3>${escapeHTML(item.title)}</h3><p><b>Affected:</b> ${escapeHTML(item.affected)}</p><p>${escapeHTML(item.explanation)}</p><p><b>Manual check:</b> ${escapeHTML(item.action)}</p>${item.impact ? `<p>${escapeHTML(item.impact)}</p>` : ""}</article>`).join("") : "<p>No rule-based signals found in the available measurements.</p>";
    const tokenChart = reportBarChart("Measured tokens by step", steps.map(step => ({
      label: step.name, values: [step.inputTokens, step.outputTokens]
    })), [{ label: "Input", color: "#628cff" }, { label: "Output", color: "#48cada" }]);
    const latencyChart = reportBarChart("Measured duration by step", steps.map(step => ({
      label: step.name, values: [step.durationMs]
    })), [{ label: "Duration (ms)", color: "#a58aff" }]);
    const generated = new Date().toLocaleString();
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Cost-Cutter report · ${escapeHTML(analysis.name)}</title>
<style>body{margin:0;background:#0b1020;color:#e8eef8;font:18px Arial,sans-serif;line-height:1.55}main{max-width:1050px;margin:36px auto;padding:0 22px}h1,h2,h3{font-family:Arial,sans-serif}h1{font-size:30px}h2{font-size:19px;margin-top:35px}h3{font-size:14px}p,small{color:#a5b2c7}.meta{color:#8da3db}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px}.card,article,section{border:1px solid #283550;background:#111a2a;border-radius:8px;padding:15px}.card b{display:block;font-size:22px;margin-top:7px}.chart{width:100%;min-width:680px}.chart-wrap{overflow-x:auto;border:1px solid #283550;background:#111a2a;border-radius:8px;padding:10px}table{width:100%;border-collapse:collapse;background:#111a2a;border-radius:8px;overflow:hidden}th,td{text-align:left;padding:10px;border-bottom:1px solid #28344a;font-size:16px}th{color:#94a4bd}article{margin:9px 0}footer{color:#76869f;margin:35px 0;font-size:15px}@media print{body{background:white;color:#111}p,small{color:#444}.card,article,section,table,.chart-wrap{background:white;border-color:#ccc}th,td{border-color:#ddd}}</style></head><body><main>
<div class="meta">COST-CUTTER · TRACE ANALYSIS · ${analysis.isSample ? "DEMONSTRATION DATA" : "MANUAL MODE"}</div><h1>${escapeHTML(analysis.name)}</h1><p>Generated ${escapeHTML(generated)} · Supplied trace measurements; estimated costs use editable rates and are not actual billing.</p>
<h2>Trace overview</h2><div class="cards"><div class="card">Total tokens<b>${measurementText(a.total, formatTokens)}</b></div><div class="card">Input tokens<b>${measurementText(a.input, formatTokens)}</b></div><div class="card">Output tokens<b>${measurementText(a.output, formatTokens)}</b></div><div class="card">Summed step duration<b>${measurementText(a.duration, formatDuration)}</b></div><div class="card">Wall-clock duration<b>${a.hasWallClock ? formatDuration(a.wallClockMs) : "Unavailable"}</b></div><div class="card">Estimated cost<b>${formatCurrency(a.totalCost)}</b></div><div class="card">Steps<b>${formatTokens(steps.length)}</b></div><div class="card">Retries recorded<b>${measurementText(a.retries, formatTokens)}</b></div></div>
<h2>Token breakdown</h2><div class="chart-wrap">${tokenChart}</div><table><thead><tr><th>Step</th><th>Type</th><th>Input</th><th>Output</th><th>Total</th></tr></thead><tbody>${tokenRows}</tbody></table>
<h2>Latency analysis</h2><p>Slowest measured step: ${a.slowest ? `${escapeHTML(a.slowest.name)} (${formatDuration(a.slowest.durationMs)})` : "Unavailable"} · Average measured step duration: ${a.averageDuration == null ? "Unavailable" : formatDuration(a.averageDuration)}</p><div class="chart-wrap">${latencyChart}</div><table><thead><tr><th>Step</th><th>Duration</th><th>Share of summed step durations</th></tr></thead><tbody>${latencyRows}</tbody></table>
<h2>Cost estimate</h2><p>Model: ${escapeHTML(analysis.pricing.model || "Not specified")} · Input rate: ${analysis.pricing.input == null ? "Not configured" : `${formatCurrency(analysis.pricing.input)} / 1M tokens`} · Output rate: ${analysis.pricing.output == null ? "Not configured" : `${formatCurrency(analysis.pricing.output)} / 1M tokens`}</p><table><thead><tr><th>Step</th><th>Input tokens</th><th>Output tokens</th><th>Estimated cost</th></tr></thead><tbody>${costRows}</tbody></table>
<h2>Optimization opportunities</h2>${insightList}<footer>Measurements are limited to information supplied in the trace. No exact tokenization of text, actual billing, guaranteed savings, or output-quality equivalence is implied.</footer></main></body></html>`;
  }

  function exportReport(analysis) {
    if (!analysis) {
      toast("Analyse a trace before exporting a report.", "error");
      return;
    }
    const blob = new Blob([reportDocument(analysis)], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `cost-cutter-${analysis.name.replace(/[^a-z0-9_-]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || "trace"}-report.html`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("Trace report downloaded.", "success");
  }

  function exportComparisonReport() {
    if (!latestComparison) {
      toast("Run a comparison before exporting its report.", "error");
      return;
    }
    const content = comparisonReportSection(latestComparison);
    const report = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Cost-Cutter comparison report</title><style>body{margin:0;background:#0b1020;color:#e8eef8;font:18px Arial,sans-serif;line-height:1.55}main{max-width:1050px;margin:36px auto;padding:0 22px}h1,h2,h3{font-family:Arial,sans-serif}h1{font-size:28px}h2{font-size:19px;margin-top:30px}p{color:#a5b2c7}.chart{width:100%;min-width:680px}.chart-wrap{overflow-x:auto;border:1px solid #283550;background:#111a2a;border-radius:8px;padding:10px}table{width:100%;border-collapse:collapse;background:#111a2a;margin:12px 0}th,td{text-align:left;padding:10px;border-bottom:1px solid #28344a;font-size:16px}th{color:#94a4bd}.warning{padding:12px;background:#302719;border:1px solid #665032;border-radius:7px;color:#e2bd7e}</style></head><body><main><div style="color:#8da3db">COST-CUTTER · MANUAL TRACE COMPARISON</div><h1>Before-and-after comparison</h1><p>Generated ${escapeHTML(new Date().toLocaleString())}. Results are based on supplied measurements; reduced resource use does not establish equivalent output quality.</p><div class="warning">Evaluate output quality separately for your use case. Cost values are estimates only and require configured rates.</div>${content}</main></body></html>`;
    const blob = new Blob([report], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "cost-cutter-comparison-report.html";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("Comparison report downloaded.", "success");
  }

  function comparisonMetrics(parsed, pricing) {
    const analytics = calculate(parsed, pricing);
    return [
      { key: "total", label: "Total tokens", value: analytics.total.complete ? analytics.total.value : null, format: formatTokens, lowerIsBetter: true },
      { key: "input", label: "Input tokens", value: analytics.input.complete ? analytics.input.value : null, format: formatTokens, lowerIsBetter: true },
      { key: "output", label: "Output tokens", value: analytics.output.complete ? analytics.output.value : null, format: formatTokens, lowerIsBetter: true },
      { key: "latency", label: "Summed step duration", value: analytics.duration.complete ? analytics.duration.value : null, format: formatDuration, lowerIsBetter: true },
      { key: "wallClock", label: "Wall-clock duration", value: analytics.hasWallClock ? analytics.wallClockMs : null, format: formatDuration, lowerIsBetter: true },
      { key: "cost", label: "Estimated cost", value: analytics.totalCost, format: formatCurrency, lowerIsBetter: true },
      { key: "steps", label: "Execution steps", value: parsed.steps.length, format: formatTokens, lowerIsBetter: null },
      { key: "retries", label: "Retries recorded", value: analytics.retries.complete ? analytics.retries.value : null, format: formatTokens, lowerIsBetter: true }
    ];
  }

  function compareChange(original, optimized) {
    if (original == null || optimized == null) return { text: "Unavailable", className: "table-muted" };
    if (original === 0) {
      if (optimized === 0) return { text: "No change (both zero)", className: "table-muted" };
      return { text: "Increase from zero", className: "change-bad" };
    }
    const percent = (original - optimized) / original * 100;
    if (Math.abs(percent) < 0.005) return { text: "No change", className: "table-muted" };
    return percent > 0
      ? { text: `${formatNumber(percent)}% reduction`, className: "change-good" }
      : { text: `${formatNumber(Math.abs(percent))}% increase`, className: "change-bad" };
  }

  function compareSteps(original, optimized) {
    const makeMap = steps => {
      const map = new Map();
      for (const step of steps) map.set(step.name, [...(map.get(step.name) || []), step]);
      return map;
    };
    const originalMap = makeMap(original.steps);
    const optimizedMap = makeMap(optimized.steps);
    const names = [...new Set([...originalMap.keys(), ...optimizedMap.keys()])];
    return names.map(name => {
      const oldSteps = originalMap.get(name) || [];
      const newSteps = optimizedMap.get(name) || [];
      const count = Math.max(oldSteps.length, newSteps.length);
      return Array.from({ length: count }, (_, index) => ({
        name: count > 1 ? `${name} (${index + 1})` : name,
        original: oldSteps[index] || null,
        optimized: newSteps[index] || null
      }));
    }).flat();
  }

  function runComparison() {
    const error = $("#compare-error");
    showError(error, "");
    latestComparison = null;
    $("#compare-results").hidden = true;
    $("#compare-empty").hidden = false;
    let original, optimized;
    try {
      original = parseTrace($("#original-json").value);
      optimized = parseTrace($("#optimized-json").value);
    } catch (failure) {
      showError(error, failure.message);
      return { ok: false, reason: failure.message };
    }
    const inputRate = $("#compare-input-price").value.trim() === "" ? null : finiteNonNegative($("#compare-input-price").value);
    const outputRate = $("#compare-output-price").value.trim() === "" ? null : finiteNonNegative($("#compare-output-price").value);
    if ($("#compare-input-price").value.trim() && inputRate == null || $("#compare-output-price").value.trim() && outputRate == null) {
      const reason = "Comparison rates must be valid non-negative numbers.";
      showError(error, reason);
      return { ok: false, reason };
    }
    const pricing = { input: inputRate, output: outputRate, model: currentPricing.model };
    const metricsA = comparisonMetrics(original, pricing);
    const metricsB = comparisonMetrics(optimized, pricing);
    latestComparison = {
      original, optimized,
      originalName: original.name,
      optimizedName: optimized.name,
      metricsA, metricsB
    };
    const valuesB = Object.fromEntries(metricsB.map(metric => [metric.key, metric.value]));
    $("#compare-table").innerHTML = metricsA.map((metric, index) => {
      const change = compareChange(metric.value, metricsB[index].value);
      return `<tr><td>${escapeHTML(metric.label)}</td><td>${escapeHTML(metric.format(metric.value))}</td><td>${escapeHTML(metric.format(metricsB[index].value))}</td><td class="${change.className}">${escapeHTML(change.text)}</td></tr>`;
    }).join("");
    const comparable = metricsA.filter(metric => metric.value != null && valuesB[metric.key] != null && metric.key !== "steps" && metric.key !== "retries");
    drawChart("compare-chart", "bar", {
      labels: comparable.map(metric => metric.label),
      datasets: [
        { label: "Original", data: comparable.map(metric => metric.value), backgroundColor: "#628cff", borderRadius: 3 },
        { label: "Optimized", data: comparable.map(metric => valuesB[metric.key]), backgroundColor: "#53d6a0", borderRadius: 3 }
      ]
    }, { plugins: { legend: { position: "bottom", labels: { color: "#aab7cb", boxWidth: 8, boxHeight: 8, usePointStyle: true, font: { size: 13 } } } } });
    $("#compare-step-table").innerHTML = compareSteps(original, optimized).map(entry => `<tr><td>${escapeHTML(entry.name)}</td>
      <td>${formatTokens(entry.original && entry.original.totalTokens)}</td><td>${formatTokens(entry.optimized && entry.optimized.totalTokens)}</td>
      <td>${formatDuration(entry.original && entry.original.durationMs)}</td><td>${formatDuration(entry.optimized && entry.optimized.durationMs)}</td></tr>`).join("");
    $("#compare-summary").textContent = `${original.steps.length} original step(s) · ${optimized.steps.length} optimized step(s) · cost shown only when rates and token measurements are complete`;
    $("#compare-empty").hidden = true;
    $("#compare-results").hidden = false;
    toast("Trace comparison calculated from supplied measurements.", "success");
    return { ok: true };
  }

  function init() {
    const storedHistory = getLocalStorage(HISTORY_KEY, []);
    history = Array.isArray(storedHistory) ? storedHistory.filter(item => item && typeof item === "object" && typeof item.id === "string") : [];
    updateHistoryCount();
    loadSavedPricing();
    renderHistory();
    renderOverview();

    document.addEventListener("click", event => {
      const target = event.target.closest("[data-page-link]");
      if (target) {
        event.preventDefault();
        navigate(target.dataset.pageLink, true);
        const nav = $("#top-nav");
        nav.classList.remove("open");
        $("#mobile-menu").setAttribute("aria-expanded", "false");
        return;
      }
      const side = event.target.closest("[data-page]");
      if (side) {
        navigate(side.dataset.page, false);
        return;
      }
      const historyAction = event.target.closest("[data-history-action]");
      if (historyAction) {
        const record = history.find(item => item.id === historyAction.dataset.id);
        if (historyAction.dataset.historyAction === "open" && record) reopenHistory(record);
        if (historyAction.dataset.historyAction === "compare" && record) compareHistory(record);
        if (historyAction.dataset.historyAction === "delete") deleteHistoryItem(historyAction.dataset.id);
      }
    });

    $("#mobile-menu").addEventListener("click", () => {
      const nav = $("#top-nav");
      const open = nav.classList.toggle("open");
      $("#mobile-menu").setAttribute("aria-expanded", String(open));
    });
    $("#sidebar-toggle").addEventListener("click", () => $("#sidebar").classList.toggle("open"));
    $("#sample-trace").addEventListener("click", loadSample);
    $("#load-sample-empty").addEventListener("click", loadSample);
    $("#trace-json").addEventListener("input", () => {
      sampleLoaded = false;
      $("#trace-file").value = "";
      setJsonPreview($("#trace-json").value);
      $("#validation-status").textContent = "JSON has changed · validate before analysis";
      $("#validation-status").className = "";
    });
    $("#validate-json").addEventListener("click", () => {
      validateInput(true);
      if (!$("#trace-error").hidden) toast($("#trace-error").textContent, "error");
    });
    $("#format-json").addEventListener("click", () => {
      try {
        const parsed = JSON.parse($("#trace-json").value);
        $("#trace-json").value = JSON.stringify(parsed, null, 2);
        setJsonPreview($("#trace-json").value);
        $("#validation-status").textContent = "JSON formatted";
        $("#validation-status").className = "valid";
        showError($("#trace-error"), "");
      } catch (error) {
        showError($("#trace-error"), `Cannot format invalid JSON: ${error.message}`);
        $("#validation-status").textContent = "Invalid JSON";
        $("#validation-status").className = "invalid";
      }
    });
    $("#clear-json").addEventListener("click", () => {
      sampleLoaded = false;
      $("#trace-file").value = "";
      $("#trace-json").value = "";
      $("#validation-status").textContent = "Paste or upload a trace to begin";
      $("#validation-status").className = "";
      $("#preview-summary").textContent = "Waiting for JSON input";
      $("#preview-content").textContent = "Your formatted JSON preview will appear here.";
      showError($("#trace-error"), "");
    });
    $("#analyse-trace").addEventListener("click", () => {
      const file = $("#trace-file").files[0];
      analyzeInput($("#trace-json").value, file ? file.name : null, sampleLoaded);
    });
    $("#trace-file").addEventListener("change", event => readTraceFile(event.target.files[0], $("#trace-json")));
    const dropzone = $("#dropzone");
    ["dragenter", "dragover"].forEach(type => dropzone.addEventListener(type, event => {
      event.preventDefault();
      dropzone.classList.add("drag-over");
    }));
    ["dragleave", "drop"].forEach(type => dropzone.addEventListener(type, event => {
      event.preventDefault();
      dropzone.classList.remove("drag-over");
    }));
    dropzone.addEventListener("drop", event => readTraceFile(event.dataTransfer.files[0], $("#trace-json")));
    $("#export-report").addEventListener("click", () => exportReport(current));
    $("#token-chart-mode").addEventListener("change", renderTokenChart);
    $("#save-pricing").addEventListener("click", savePricing);
    $("#delete-history").addEventListener("click", clearHistory);
    $("#compare-traces").addEventListener("click", runComparison);
    $("#export-comparison-report").addEventListener("click", exportComparisonReport);
    ["#original-json", "#optimized-json", "#compare-input-price", "#compare-output-price"].forEach(selector => $(selector).addEventListener("input", () => {
      latestComparison = null;
      $("#compare-results").hidden = true;
      $("#compare-empty").hidden = false;
      showError($("#compare-error"), "");
    }));
    $("#original-file").addEventListener("change", event => readTraceFile(event.target.files[0], $("#original-json")));
    $("#optimized-file").addEventListener("change", event => readTraceFile(event.target.files[0], $("#optimized-json")));
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();

  return {
    page: {
      getState: agentState,
      analyzeCurrentTrace,
      compareCurrentTraces
    }
  };
})();
