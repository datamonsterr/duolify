import { createServer } from "node:http";
import { gunzipSync } from "node:zlib";

const events = [];
const eventNames = new Set([
  "outline_clarify_shown",
  "outline_clarify_answered",
]);
const capturePaths = new Set(["/batch/", "/e/", "/i/v0/e/"]);
const maxBytes = 1024 * 1024;

function send(response, status, body) {
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(body));
}

createServer(async (request, response) => {
  const { pathname } = new URL(request.url, "http://analytics");
  if (request.method === "GET" && pathname === "/events") {
    return send(response, 200, events);
  }
  if (
    request.method === "GET" &&
    pathname === "/array/phc_duolify_e2e/config"
  ) {
    return send(response, 200, { hasFeatureFlags: false });
  }
  if (request.method === "POST" && pathname === "/flags/") {
    return send(response, 200, { featureFlags: {} });
  }
  if (request.method !== "POST" || !capturePaths.has(pathname)) {
    return send(response, 404, {});
  }

  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > maxBytes) return send(response, 413, {});
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    // The browser SDK may gzip the body without a Content-Encoding header.
    const json =
      body[0] === 0x1f && body[1] === 0x8b
        ? gunzipSync(body, { maxOutputLength: maxBytes }).toString()
        : body.toString();
    const data = JSON.parse(json);
    const batch = Array.isArray(data.batch) ? data.batch : [data];
    for (const { event, distinct_id, properties } of batch) {
      if (eventNames.has(event)) {
        events.push({
          event,
          distinct_id: distinct_id ?? properties?.distinct_id,
          properties,
        });
      }
    }
    if (events.length > 100) events.splice(0, events.length - 100);
    send(response, 200, { status: 1 });
  } catch {
    send(response, 400, {});
  }
}).listen(8080, "0.0.0.0");
