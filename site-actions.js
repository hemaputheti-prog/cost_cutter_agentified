import { App } from "./src/main.js";

class SiteActions {
  static registerActions(actions) {
    actions.register({
      name: "get_analysis_state",
      description: "Read whether a trace or comparison is ready and the latest measured summary and rule-based signals. Returns aggregate measurements and signal text only; it never returns raw trace JSON, prompt payloads, tool outputs, trace names or step names. Call before answering questions about the current analysis. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false
      },
      execute: SiteActions.getAnalysisState
    });
    actions.register({
      name: "analyze_current_trace",
      description: "Analyze the JSON trace already entered in the Trace analyser and show its measured report. Call only when the visitor asks to analyze the current trace. Returns measured aggregates and privacy-reduced signals, not raw trace content. It does not infer missing measurements, configure prices, or change a workflow.",
      effect: "write",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false
      },
      execute: SiteActions.analyzeCurrentTrace
    });
    actions.register({
      name: "compare_current_traces",
      description: "Compare the two JSON traces already entered in Compare traces and show measured differences. Call only when the visitor asks to compare the entered traces. Returns measurement labels and values only, not trace text or names. It does not establish equivalent output quality or guaranteed savings.",
      effect: "write",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false
      },
      execute: SiteActions.compareCurrentTraces
    });
  }

  static getAnalysisState() {
    return App.page.getState();
  }

  static analyzeCurrentTrace() {
    return App.page.analyzeCurrentTrace();
  }

  static compareCurrentTraces() {
    return App.page.compareCurrentTraces();
  }
}

export const registerActions = SiteActions.registerActions;
