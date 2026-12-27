# Cost-Cutter Agentified

Cost-Cutter helps you understand AI workflow traces. Enter a trace to review its measured
token use and latency, and compare it with a second trace. The optional assistant explains
the results using the measurements already shown in the page.

## What it does

- Profiles and compares traces in the browser.
- Shows estimated costs when you provide rates.
- Lets the assistant explain the page's privacy-reduced analysis results.
- Keeps working as a trace profiler even if you do not use the assistant.

Costs are estimates, not billing amounts. Rule-based signals and suggestions do not
guarantee savings or equivalent output quality. The assistant does not receive raw trace
JSON, payloads, or trace and step names.

## Use it on your device

After the site is deployed, open its HTTPS address in a current desktop or mobile browser.
There is nothing to install. To use the assistant, choose a model provider and configure
your key in the assistant's AI model settings. Provider usage may incur charges. Never put
API keys in this repository.

## Run locally

Browsers block JavaScript modules, local storage, and workers when a page is opened
directly from `file://`. On Windows, double-click `start-local.bat` to start the local
server and open the site. Keep the server window open while using Cost-Cutter.

Alternatively, install Node.js and npm, open this folder in PowerShell, and run:

```powershell
npm start
```

Open `http://localhost:8788` in your browser and keep the terminal running while you use
the site. The built-in server uses Node.js only and applies the security headers required
by the assistant's sandbox worker. The local URL is for this computer; use the deployed
HTTPS address on phones or other devices.

## Test

From this folder, run:

```powershell
npm test
```

## Deploy with Cloudflare Pages

Connect this repository to Cloudflare Pages with this folder as the project root.
Choose no framework preset, leave the build command blank, and set the build output
directory to `.`. Keep the `_headers` file: it enables cross-origin discovery and applies
the restrictive Content Security Policy required by the coded-tool sandbox worker.

This is a static browser app. It does not provide a public MCP server; that requires a
separate application host.
