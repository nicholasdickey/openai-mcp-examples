import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import fs from "node:fs";
import path from "node:path";
import { URL, fileURLToPath } from "node:url";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import {
  CallToolRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  type CallToolRequest,
  type ListResourceTemplatesRequest,
  type ListResourcesRequest,
  type ListToolsRequest,
  type ReadResourceRequest,
  type Resource,
  type ResourceTemplate,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

type PizzazWidget = {
  id: string;
  title: string;
  templateUri: string;
  invoking: string;
  invoked: string;
  html: string;
  responseText: string;
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..", "..");
const ASSETS_DIR = path.resolve(ROOT_DIR, "assets");

// Base URL for allowed domains (Render provides RENDER_EXTERNAL_URL)
const RENDER_DOMAIN = "https://pizzaz-mcp-fu0o.onrender.com";
const baseUrlRaw =
  process.env.RENDER_EXTERNAL_URL ??
  process.env.BASE_URL ??
  RENDER_DOMAIN;
const baseUrl = baseUrlRaw.replace(/\/+$/, "") || RENDER_DOMAIN;

// Domains for network connections (fetch, XHR, WebSocket)
const CONNECT_DOMAINS = [
  baseUrl,
  RENDER_DOMAIN,
  "https://api.mapbox.com",
  "https://events.mapbox.com",
  "https://*.tiles.mapbox.com",
  "https://*.mapbox.com",
  "https://*.mapboxcdn.com",
  "https://mapbox.com",
  "https://persistent.oaistatic.com",
];

// Domains for loading resources (scripts, styles, images, fonts)
const RESOURCE_DOMAINS = [
  baseUrl,
  RENDER_DOMAIN,
  "https://api.mapbox.com",
  "https://events.mapbox.com",
  "https://*.tiles.mapbox.com",
  "https://*.mapbox.com",
  "https://*.mapboxcdn.com",
  "https://mapbox.com",
  "https://cdn.mapbox.com",
  "https://fonts.googleapis.com",
  "https://fonts.gstatic.com",
  "https://persistent.oaistatic.com",
];

function readWidgetHtml(componentName: string): string {
  console.log("[BOOT] readWidgetHtml", { componentName, assetsDir: ASSETS_DIR });
  if (!fs.existsSync(ASSETS_DIR)) {
    throw new Error(
      `Widget assets not found. Expected directory ${ASSETS_DIR}. Run "pnpm run build:pizzaz" before starting the server.`
    );
  }

  const directPath = path.join(ASSETS_DIR, `${componentName}.html`);
  let htmlContents: string | null = null;

  if (fs.existsSync(directPath)) {
    htmlContents = fs.readFileSync(directPath, "utf8");
  } else {
    const candidates = fs
      .readdirSync(ASSETS_DIR)
      .filter(
        (file) => file.startsWith(`${componentName}-`) && file.endsWith(".html")
      )
      .sort();
    const fallback = candidates[candidates.length - 1];
    if (fallback) {
      htmlContents = fs.readFileSync(path.join(ASSETS_DIR, fallback), "utf8");
    }
  }

  if (!htmlContents) {
    throw new Error(
      `Widget HTML for "${componentName}" not found in ${ASSETS_DIR}. Run "pnpm run build:pizzaz" to generate the assets.`
    );
  }

  console.log("[BOOT] Loaded widget HTML", { componentName, size: htmlContents.length });
  return htmlContents;
}

function widgetDescriptorMeta(widget: PizzazWidget) {
  return {
    "openai/outputTemplate": widget.templateUri,
    "openai/toolInvocation/invoking": widget.invoking,
    "openai/toolInvocation/invoked": widget.invoked,
    "openai/widgetAccessible": true,
    // Required for app submission: unique domain where widget assets are served
    "openai/widgetDomain": baseUrl,
    "openai/widgetCSP": {
      connect_domains: CONNECT_DOMAINS,
      resource_domains: RESOURCE_DOMAINS,
    },
  } as const;
}

function widgetInvocationMeta(widget: PizzazWidget) {
  return {
    "openai/toolInvocation/invoking": widget.invoking,
    "openai/toolInvocation/invoked": widget.invoked,
  } as const;
}

console.log("[BOOT] Loading widget HTML assets from", ASSETS_DIR);

const widgets: PizzazWidget[] = [
  {
    id: "pizza-map",
    title: "Show Pizza Map",
    templateUri: "ui://widget/pizza-map.html",
    invoking: "Hand-tossing a map",
    invoked: "Served a fresh map",
    html: readWidgetHtml("pizzaz"),
    responseText: "Rendered a pizza map!",
  },
  {
    id: "pizza-carousel",
    title: "Show Pizza Carousel",
    templateUri: "ui://widget/pizza-carousel.html",
    invoking: "Carousel some spots",
    invoked: "Served a fresh carousel",
    html: readWidgetHtml("pizzaz-carousel"),
    responseText: "Rendered a pizza carousel!",
  },
  {
    id: "pizza-albums",
    title: "Show Pizza Album",
    templateUri: "ui://widget/pizza-albums.html",
    invoking: "Hand-tossing an album",
    invoked: "Served a fresh album",
    html: readWidgetHtml("pizzaz-albums"),
    responseText: "Rendered a pizza album!",
  },
  {
    id: "pizza-list",
    title: "Show Pizza List",
    templateUri: "ui://widget/pizza-list.html",
    invoking: "Hand-tossing a list",
    invoked: "Served a fresh list",
    html: readWidgetHtml("pizzaz-list"),
    responseText: "Rendered a pizza list!",
  },
  {
    id: "pizza-shop",
    title: "Open Pizzaz Shop",
    templateUri: "ui://widget/pizza-shop.html",
    invoking: "Opening the shop",
    invoked: "Shop opened",
    html: readWidgetHtml("pizzaz-shop"),
    responseText: "Rendered the Pizzaz shop!",
  },
];

const widgetsById = new Map<string, PizzazWidget>();
const widgetsByUri = new Map<string, PizzazWidget>();

widgets.forEach((widget) => {
  widgetsById.set(widget.id, widget);
  widgetsByUri.set(widget.templateUri, widget);
});
console.log("[BOOT] Registered widgets:", widgets.map((w) => ({ id: w.id, title: w.title })));

const toolInputSchema = {
  type: "object",
  properties: {
    pizzaTopping: {
      type: "string",
      description: "Topping to mention when rendering the widget.",
    },
  },
  required: ["pizzaTopping"],
  additionalProperties: false,
} as const;

const toolInputParser = z.object({
  pizzaTopping: z.string(),
});

const tools: Tool[] = widgets.map((widget) => ({
  name: widget.id,
  description: widget.title,
  inputSchema: toolInputSchema,
  title: widget.title,
  _meta: widgetDescriptorMeta(widget),
  // To disable the approval prompt for the widgets
  annotations: {
    destructiveHint: false,
    openWorldHint: false,
    readOnlyHint: true,
  },
}));

const resources: Resource[] = widgets.map((widget) => ({
  uri: widget.templateUri,
  name: widget.title,
  description: `${widget.title} widget markup`,
  mimeType: "text/html+skybridge",
  _meta: widgetDescriptorMeta(widget),
}));

const resourceTemplates: ResourceTemplate[] = widgets.map((widget) => ({
  uriTemplate: widget.templateUri,
  name: widget.title,
  description: `${widget.title} widget markup`,
  mimeType: "text/html+skybridge",
  _meta: widgetDescriptorMeta(widget),
}));

function createPizzazServer(): Server {
  const server = new Server(
    {
      name: "pizzaz-node",
      version: "0.1.0",
    },
    {
      capabilities: {
        resources: {},
        tools: {},
      },
    }
  );

  server.setRequestHandler(
    ListResourcesRequestSchema,
    async (request: ListResourcesRequest) => {
      console.log("[MCP ListResources] INPUT", JSON.stringify(request, null, 2));
      const result = { resources };
      console.log("[MCP ListResources] OUTPUT", JSON.stringify(result, null, 2));
      return result;
    }
  );

  server.setRequestHandler(
    ReadResourceRequestSchema,
    async (request: ReadResourceRequest) => {
      console.log("[MCP ReadResource] INPUT", JSON.stringify(request, null, 2));
      const widget = widgetsByUri.get(request.params.uri);

      if (!widget) {
        console.log("[MCP ReadResource] ERROR Unknown resource:", request.params.uri);
        throw new Error(`Unknown resource: ${request.params.uri}`);
      }

      const result = {
        contents: [
          {
            uri: widget.templateUri,
            mimeType: "text/html+skybridge",
            text: widget.html,
            _meta: widgetDescriptorMeta(widget),
          },
        ],
      };
      console.log("[MCP ReadResource] OUTPUT", {
        uri: result.contents[0].uri,
        mimeType: result.contents[0].mimeType,
        textLength: result.contents[0].text.length,
        _meta: result.contents[0]._meta,
      });
      return result;
    }
  );

  server.setRequestHandler(
    ListResourceTemplatesRequestSchema,
    async (request: ListResourceTemplatesRequest) => {
      console.log("[MCP ListResourceTemplates] INPUT", JSON.stringify(request, null, 2));
      const result = { resourceTemplates };
      console.log("[MCP ListResourceTemplates] OUTPUT", JSON.stringify(result, null, 2));
      return result;
    }
  );

  server.setRequestHandler(
    ListToolsRequestSchema,
    async (request: ListToolsRequest) => {
      console.log("[MCP ListTools] INPUT", JSON.stringify(request, null, 2));
      const result = { tools };
      console.log("[MCP ListTools] OUTPUT", JSON.stringify(result, null, 2));
      return result;
    }
  );

  server.setRequestHandler(
    CallToolRequestSchema,
    async (request: CallToolRequest) => {
      console.log("[MCP CallTool] INPUT", JSON.stringify(request, null, 2));
      const widget = widgetsById.get(request.params.name);

      if (!widget) {
        console.log("[MCP CallTool] ERROR Unknown tool:", request.params.name);
        throw new Error(`Unknown tool: ${request.params.name}`);
      }

      const args = toolInputParser.parse(request.params.arguments ?? {});
      console.log("[MCP CallTool] PARSED_ARGS", args);

      const result = {
        content: [
          {
            type: "text",
            text: widget.responseText,
          },
        ],
        structuredContent: {
          pizzaTopping: args.pizzaTopping,
        },
        _meta: widgetInvocationMeta(widget),
      };
      console.log("[MCP CallTool] OUTPUT", JSON.stringify(result, null, 2));
      return result;
    }
  );

  return server;
}

type SessionRecord = {
  server: Server;
  transport: SSEServerTransport;
};

const sessions = new Map<string, SessionRecord>();

const ssePath = "/mcp";
const postPath = "/mcp/messages";

async function handleSseRequest(res: ServerResponse) {
  console.log("[HTTP SSE] New SSE connection request");
  res.setHeader("Access-Control-Allow-Origin", "*");
  const server = createPizzazServer();
  const transport = new SSEServerTransport(postPath, res);
  const sessionId = transport.sessionId;
  console.log("[HTTP SSE] Session created", { sessionId, postPath });

  sessions.set(sessionId, { server, transport });
  console.log("[HTTP SSE] Active sessions count:", sessions.size);

  transport.onclose = async () => {
    console.log("[HTTP SSE] Session closing", { sessionId });
    sessions.delete(sessionId);
    await server.close();
    console.log("[HTTP SSE] Session closed, active sessions:", sessions.size);
  };

  transport.onerror = (error) => {
    console.error("[HTTP SSE] Transport error", { sessionId, error });
  };

  try {
    await server.connect(transport);
    console.log("[HTTP SSE] Server connected successfully", { sessionId });
  } catch (error) {
    sessions.delete(sessionId);
    console.error("[HTTP SSE] Failed to start SSE session", { sessionId, error });
    if (!res.headersSent) {
      res.writeHead(500).end("Failed to establish SSE connection");
    }
  }
}

async function handlePostMessage(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL
) {
  const sessionId = url.searchParams.get("sessionId");
  console.log("[HTTP POST] Message received", {
    path: url.pathname,
    sessionId,
    url: url.toString(),
  });

  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "content-type");

  if (!sessionId) {
    console.log("[HTTP POST] ERROR Missing sessionId");
    res.writeHead(400).end("Missing sessionId query parameter");
    return;
  }

  const session = sessions.get(sessionId);

  if (!session) {
    console.log("[HTTP POST] ERROR Unknown session", { sessionId, activeSessions: [...sessions.keys()] });
    res.writeHead(404).end("Unknown session");
    return;
  }

  try {
    console.log("[HTTP POST] Forwarding to transport", { sessionId });
    await session.transport.handlePostMessage(req, res);
    console.log("[HTTP POST] Message processed successfully", { sessionId });
  } catch (error) {
    console.error("[HTTP POST] Failed to process message", { sessionId, error });
    if (!res.headersSent) {
      res.writeHead(500).end("Failed to process message");
    }
  }
}

const portEnv = Number(process.env.PORT ?? 8000);
const port = Number.isFinite(portEnv) ? portEnv : 8000;

const httpServer = createServer(
  async (req: IncomingMessage, res: ServerResponse) => {
    if (!req.url) {
      console.log("[HTTP] ERROR Missing URL");
      res.writeHead(400).end("Missing URL");
      return;
    }

    const url = new URL(req.url, `http://${req.headers.host ?? "localhost"}`);
    console.log("[HTTP] Incoming request", {
      method: req.method,
      pathname: url.pathname,
      search: url.search || "(none)",
    });

    if (
      req.method === "OPTIONS" &&
      (url.pathname === ssePath || url.pathname === postPath)
    ) {
      console.log("[HTTP] CORS preflight", { pathname: url.pathname });
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "content-type",
      });
      res.end();
      return;
    }

    if (req.method === "GET" && url.pathname === ssePath) {
      await handleSseRequest(res);
      return;
    }

    if (req.method === "POST" && url.pathname === postPath) {
      await handlePostMessage(req, res, url);
      return;
    }

    if (req.method === "GET" && url.pathname === "/health") {
      console.log("[HTTP] Health check");
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
      return;
    }

    console.log("[HTTP] 404 Not Found", { pathname: url.pathname });
    res.writeHead(404).end("Not Found");
  }
);

httpServer.on("clientError", (err: Error, socket) => {
  console.error("[HTTP] Client error", err);
  socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
});

httpServer.listen(port, () => {
  console.log("[SERVER] Pizzaz MCP server listening on http://localhost:" + port);
  console.log("[SERVER] SSE stream: GET http://localhost:" + port + ssePath);
  console.log(
    "[SERVER] Message post endpoint: POST http://localhost:" + port + postPath + "?sessionId=..."
  );
  console.log("[SERVER] MCP tools:", tools.map((t) => t.name).join(", "));
});
