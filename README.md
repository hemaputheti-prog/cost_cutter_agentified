# Cost-Cutter Agentified

Cost-Cutter's existing trace profiler is unchanged in theme and remains usable without
the assistant. The assistant can read privacy-reduced analysis results, analyze the trace
already entered, and compare the two traces already entered. It cannot return raw trace
JSON, payloads, or trace and step names.

## Run and test

Serve this folder with the official `serve_site.mjs` from the Open Agentic Web
`agentify-website` skill. Use that server's static-hosting headers for runtime workers and
discovery files. Configure the assistant's model in its settings; do not put provider
keys in source files or publish them.

For Cloudflare Pages, use this folder as the project root, leave the build command blank,
and set the output directory to `.`. Keep `_headers`: it enables cross-origin discovery
and applies the required restrictive CSP to the coded-tool sandbox worker.

Run the focused page-action tests from this folder:

```powershell
npm test
```

Rebuild or check `cost_cutter.network.json` from `cost_cutter.hocon` with the official
`build_network.mjs` script. Do not hand-edit generated network or discovery files.

Analysis is based on measurements supplied in the trace. Costs are estimates, and
suggestions do not guarantee savings or equivalent output quality.
