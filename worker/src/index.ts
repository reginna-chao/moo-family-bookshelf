import { OpenAPIHono } from "@hono/zod-openapi";
import { swaggerUI } from "@hono/swagger-ui";
import { ACCESS_CODE_HEADER } from "moo-family-bookshelf-shared/publicShelf/accessCode";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { routePath } from "hono/route";
import { withKvOpCounting } from "./middleware/kvOpCounting";
import { rateLimit } from "./middleware/rateLimit";
import { authMiddleware } from "./middleware/auth";
import { accountDeletionGuard } from "./middleware/accountDeletionGuard";
import { sweepDeletedAccounts } from "./services/accountDeletionSweep";
import { userRoutes } from "./routes/user";
import { userNewBookDefaultRoutes } from "./routes/userNewBookDefault";
import { userSettingsRoutes } from "./routes/userSettings";
import { userPushRoutes } from "./routes/userPush";
import { userBorrowedBooksRoutes } from "./routes/userBorrowedBooks";
import { familyRoutes } from "./routes/family";
import { bookshelfRoutes } from "./routes/bookshelf";
import { borrowRoutes } from "./routes/borrow";
import { borrowBatchRoutes } from "./routes/borrowBatch";
import { authRoutes } from "./routes/auth";
import { verifyRoutes } from "./routes/verify";
import { publicShelfRoutes, publicQueryRoutes } from "./routes/publicShelf";
import { bodyLimitFor, payloadTooLargeMessage } from "./utils/bodyLimit";
import { clientErrorFor, jsonError } from "./utils/errors";
import { summarizeErrorForLog } from "./utils/errorLog";
import { isDevMode, type Env } from "./utils/env";

export type { Env } from "./utils/env";
export { isDevMode } from "./utils/env";
// The Durable Object class behind the ATTEMPT_BUDGET binding (wrangler.toml); the runtime needs it exported here.
export { AttemptBudgetObject } from "./durable/attemptBudgetObject";

/** Check if the origin is allowed for CORS */
export function isAllowedOrigin(origin: string, devMode?: boolean): boolean {
  // Readmoo: read. (legacy) and next. (new bookshelf) host the content script — listed explicitly so
  // the intent is testable; the subdomain regex stays the catch-all for any other readmoo subdomain.
  if (origin === "https://readmoo.com") return true;
  if (origin === "https://read.readmoo.com") return true;
  if (origin === "https://next.readmoo.com") return true;
  if (/^https:\/\/[a-zA-Z0-9-]+\.readmoo\.com$/.test(origin)) return true;

  // PWA on Cloudflare Pages (production + preview deploys)
  if (origin === "https://moo-family-bookshelf.pages.dev") return true;
  if (/^https:\/\/[a-z0-9]+\.moo-family-bookshelf\.pages\.dev$/.test(origin))
    return true;

  // PWA on Cloudflare Pages (dev + preview deploys)
  if (origin === "https://moo-family-bookshelf-dev.pages.dev") return true;
  if (
    /^https:\/\/[a-z0-9]+\.moo-family-bookshelf-dev\.pages\.dev$/.test(origin)
  )
    return true;

  // localhost (any port, http or https, dev only — gated behind DEV_MODE binding)
  if (devMode && /^https?:\/\/localhost(:\d+)?$/.test(origin)) return true;

  // RFC 1918 private IPs (dev only — for LAN testing, e.g. PWA on mobile)
  // 10.x.x.x, 172.16.x.x–172.31.x.x, 192.168.x.x
  if (
    devMode &&
    /^https?:\/\/(10(\.\d{1,3}){3}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}|192\.168(\.\d{1,3}){2})(:\d+)?$/.test(
      origin,
    )
  )
    return true;

  // Chrome Extension
  if (/^chrome-extension:\/\/[a-z]{32}$/.test(origin)) return true;

  return false;
}

const app = new OpenAPIHono<{ Bindings: Env }>();

// Security headers on ALL responses
app.use("*", async (c, next) => {
  await next();
  c.res.headers.set("X-Content-Type-Options", "nosniff");
  c.res.headers.set("X-Frame-Options", "DENY");
  c.res.headers.set(
    "Strict-Transport-Security",
    "max-age=31536000; includeSubDomains",
  );
  c.res.headers.set("X-XSS-Protection", "0");
  c.res.headers.set("X-Robots-Tag", "noindex");
});

// CORS with dynamic origin validation
app.use("*", async (c, next) => {
  const devMode = isDevMode(c.env);
  const middleware = cors({
    origin: (origin) => (isAllowedOrigin(origin, devMode) ? origin : ""),
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization", ACCESS_CODE_HEADER],
    maxAge: 86400,
  });
  return middleware(c, next);
});

// Request body size limit for API routes — per route (utils/bodyLimit.ts)
app.use("/api/*", async (c, next) => {
  const limit = bodyLimitFor(c.req.method, c.req.path);
  const tooLarge = () =>
    jsonError(c, 413, "PAYLOAD_TOO_LARGE", payloadTooLargeMessage(limit));
  const contentLength = c.req.header("Content-Length");
  if (contentLength !== undefined) {
    // A present but non-numeric Content-Length (empty included) is refused fail-closed.
    if (!/^\d+$/.test(contentLength)) return tooLarge();
    if (parseInt(contentLength, 10) > limit.maxBytes) return tooLarge();
    return next();
  }
  if (c.req.method === "GET" || c.req.method === "HEAD") return next();
  // No length (DELETE /api/user/:id's body included, #396): hono/body-limit counts it as it
  // streams and stops at the limit instead of buffering (#361). GET / HEAD carry no body.
  return bodyLimit({ maxSize: limit.maxBytes, onError: tooLarge })(c, next);
});

// Per-request KV operation logging (middleware/kvOpCounting.ts) — must stay
// ahead of rateLimit and authMiddleware so their KV operations are counted too.
app.use("/api/*", withKvOpCounting);

// Rate limiting for API routes
app.use("/api/*", rateLimit);

// Auth middleware (optional Bearer token)
app.use("/api/*", authMiddleware);

// Post-write check of an account deletion (#468): inside withKvOpCounting, needs authMiddleware's context values.
app.use("/api/*", accountDeletionGuard);

// Health check
app.get("/", (c) => c.json({ status: "ok", service: "moo-family-bookshelf" }));

/** Bump only on a breaking API change (docs/architecture.md → 何時遞增 API_VERSION, row 變更認證機制). 4 = self-leave /
 *  transfer require the current PIN/pattern: docs/architecture.md → `API_VERSION = 4`：離開家庭與轉移管理權要先確認目前的密鑰. */
const API_VERSION = 4;
const SERVER_VERSION = "0.1.0";

app.get("/api/version", (c) =>
  c.json({ data: { apiVersion: API_VERSION, serverVersion: SERVER_VERSION } }),
);

// Dev-only: OpenAPI spec + Swagger UI
app.get("/api/_openapi.json", (c) => {
  if (!isDevMode(c.env)) {
    return jsonError(c, 404, "NOT_FOUND", "Route not found");
  }
  const spec = app.getOpenAPI31Document({
    openapi: "3.1.0",
    info: { title: "MooFamily Bookshelf API", version: SERVER_VERSION },
  });
  return c.json(spec);
});

app.get("/api/_docs", async (c) => {
  if (!isDevMode(c.env)) {
    return jsonError(c, 404, "NOT_FOUND", "Route not found");
  }
  const handler = swaggerUI({ url: "/api/_openapi.json" });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return handler(c as any, async () => {}) as unknown as Response;
});

// Routes
app.route("/api/user", userRoutes);
app.route("/api/user", userNewBookDefaultRoutes);
app.route("/api/user", userSettingsRoutes);
app.route("/api/user", userPushRoutes);
app.route("/api/user", userBorrowedBooksRoutes);
app.route("/api/user", verifyRoutes);
app.route("/api/user", publicShelfRoutes);
app.route("/api/family", familyRoutes);
app.route("/api/auth", authRoutes);
app.route("/api", bookshelfRoutes);
app.route("/api", borrowRoutes);
app.route("/api", borrowBatchRoutes);
app.route("/api", publicQueryRoutes);

// 404 fallback
app.notFound((c) => jsonError(c, 404, "NOT_FOUND", "Route not found"));

// Error handler: a client-fault HTTPException keeps its 4xx (clientErrorFor in utils/errors.ts);
// only a genuine server fault is logged and answered 500.
app.onError((err, c) => {
  const clientError = clientErrorFor(err);
  if (clientError) {
    return jsonError(
      c,
      clientError.status,
      clientError.code,
      clientError.message,
    );
  }
  console.error("Unhandled error:", {
    err: summarizeErrorForLog(err),
    method: c.req.method,
    route: routePath(c, -1),
  });
  return jsonError(c, 500, "INTERNAL_ERROR", "Internal server error");
});

// Cron trigger (production only, worker/wrangler.toml): finishes interrupted or raced account deletions.
const scheduled = (controller: ScheduledController, env: Env) =>
  sweepDeletedAccounts(env.KV, controller.scheduledTime);

// Object.assign keeps `app.request` and its type for the tests.
export default Object.assign(app, { scheduled });
