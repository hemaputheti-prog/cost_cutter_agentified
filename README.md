# Cost-Cutter

The complete website, source code, tests, and local server are in
[`cost-cutter_agentified`](./cost-cutter_agentified/README.md).

## Run on Windows

Double-click [`start-local.bat`](./start-local.bat). It starts the local server and opens
the website in your browser. Keep the server window open while using the site.

Browsers block the website's JavaScript and actions when `index.html` is opened directly
as a `file://` URL. To start it from PowerShell instead, run `npm start` in this folder
and open `http://127.0.0.1:8788`.

Run the project tests with `npm test`.
