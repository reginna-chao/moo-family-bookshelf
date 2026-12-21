/** `GET` / `PUT /api/user/:id/push` and `POST /api/user/:id/push/remove` — the caller's browser push
 *  subscriptions for borrow notifications. Design: docs/architecture.md → 借閱推播通知. */
import { OpenAPIHono, createRoute } from "@hono/zod-openapi";
import { getVapidConfig, type Env } from "../utils/env";
import { BoolFlag } from "../kv/schema";
import {
  putPushSubscriptions,
  readPushSubscriptions,
} from "../kv/pushSubscriptions";
import {
  parsePushSubscriptionBody,
  parseRemoveBody,
  removeSubscription,
  upsertSubscription,
} from "../services/pushSubscription";
import {
  getAuthenticatedUserId,
  getPresentedAuthToken,
} from "../middleware/auth";
import { enforcePerUserRateLimit } from "../middleware/rateLimit";
import { hashAuthToken } from "../utils/crypto";
import { isJsonObject } from "../utils/validation";
import { defaultHook, jsonRes } from "../utils/openapi";
import { jsonError } from "../utils/errors";
import { UserIdParam } from "../schemas/common";

export const userPushRoutes = new OpenAPIHono<{ Bindings: Env }>({
  defaultHook,
});

/** Shared by PUT and remove, charged to the authenticated caller (Invariant 6). */
const PUSH_SUBSCRIPTION_LIMIT = {
  scope: "push-subscription",
  max: 10,
  windowSec: 3600,
} as const;

const getPushRoute = createRoute({
  method: "get",
  path: "/{id}/push",
  tags: ["User"],
  summary: "Get push notification config",
  description:
    "Return `{ vapidPublicKey }`, the key a browser subscribes with. 404 " +
    "`PUSH_NOT_CONFIGURED` when this server has no VAPID keys; a 404 " +
    "`NOT_FOUND` means the Worker predates this route. Reads no KV.",
  request: {
    params: UserIdParam,
  },
  responses: {
    200: jsonRes("Push configuration"),
    400: jsonRes("Invalid request"),
    401: jsonRes("Unauthorized"),
    403: jsonRes("Forbidden"),
    404: jsonRes("Push not configured"),
  },
});

const putPushRoute = createRoute({
  method: "put",
  path: "/{id}/push",
  tags: ["User"],
  summary: "Register a push subscription",
  description:
    "Body `{ endpoint, keys: { p256dh, auth } }` from the browser's " +
    "PushSubscription. The endpoint must be https on a known push service. " +
    "Re-registering an endpoint refreshes it; at most 10 per account. The " +
    "subscription follows the login that registered it: once that login is " +
    "revoked or expires, nothing more is sent to it.",
  request: {
    params: UserIdParam,
  },
  responses: {
    200: jsonRes("Subscription registered"),
    400: jsonRes("Invalid request"),
    401: jsonRes("Unauthorized"),
    403: jsonRes("Forbidden"),
    404: jsonRes("Push not configured"),
    429: jsonRes("Rate limited"),
  },
});

const removePushRoute = createRoute({
  method: "post",
  path: "/{id}/push/remove",
  tags: ["User"],
  summary: "Remove a push subscription",
  description:
    "Body `{ endpoint }`. Idempotent: answers `{ removed: 1 }` whether or not " +
    "the endpoint was registered. Works even when push is not configured.",
  request: {
    params: UserIdParam,
  },
  responses: {
    200: jsonRes("Subscription removed"),
    400: jsonRes("Invalid request"),
    401: jsonRes("Unauthorized"),
    403: jsonRes("Forbidden"),
    429: jsonRes("Rate limited"),
  },
});

userPushRoutes.openapi(getPushRoute, (c) => {
  // Format already enforced by UserIdParam (400 INVALID_USER_ID).
  const { id: userId } = c.req.valid("param");

  const authUserId = getAuthenticatedUserId(c);
  if (!authUserId) {
    return jsonError(c, 401, "UNAUTHORIZED", "Authentication required");
  }
  if (authUserId !== userId) {
    return jsonError(c, 403, "FORBIDDEN", "Cannot access another user's data");
  }

  const config = getVapidConfig(c.env);
  if (!config) {
    return jsonError(
      c,
      404,
      "PUSH_NOT_CONFIGURED",
      "Push notifications are not configured on this server",
    );
  }
  return c.json({ data: { vapidPublicKey: config.publicKey } });
});

userPushRoutes.openapi(putPushRoute, async (c) => {
  // Format already enforced by UserIdParam (400 INVALID_USER_ID).
  const { id: userId } = c.req.valid("param");

  const authUserId = getAuthenticatedUserId(c);
  const presentedToken = getPresentedAuthToken(c);
  if (!authUserId || presentedToken === null) {
    return jsonError(c, 401, "UNAUTHORIZED", "Authentication required");
  }
  if (authUserId !== userId) {
    return jsonError(c, 403, "FORBIDDEN", "Cannot modify another user's data");
  }

  // Zero-I/O refusal before the charge: an unconfigured server spends nobody's quota.
  if (!getVapidConfig(c.env)) {
    return jsonError(
      c,
      404,
      "PUSH_NOT_CONFIGURED",
      "Push notifications are not configured on this server",
    );
  }

  // Hourly write ceiling charged before parsing — backend.md → Route handler invariants.
  const rateLimitResponse = await enforcePerUserRateLimit(c, {
    userId: authUserId,
    ...PUSH_SUBSCRIPTION_LIMIT,
  });
  if (rateLimitResponse) return rateLimitResponse;

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return jsonError(c, 400, "INVALID_JSON", "Request body must be valid JSON");
  }
  if (!isJsonObject(body)) {
    return jsonError(
      c,
      400,
      "INVALID_PAYLOAD",
      "Request body must be an object",
    );
  }

  const parsed = parsePushSubscriptionBody(body);
  if (!parsed.ok) {
    return parsed.code === "INVALID_PUSH_ENDPOINT"
      ? jsonError(
          c,
          400,
          "INVALID_PUSH_ENDPOINT",
          "endpoint must be an https URL of a known push service",
        )
      : jsonError(
          c,
          400,
          "INVALID_FIELDS",
          "endpoint and keys.p256dh / keys.auth are required and must be valid",
        );
  }

  const tokenHash = await hashAuthToken(presentedToken);
  const nowMs = Date.now();
  const stored = await readPushSubscriptions(c.env.KV, userId, nowMs);
  const next = upsertSubscription(
    stored,
    { ...parsed.value, tokenHash },
    new Date(nowMs).toISOString(),
  );
  await putPushSubscriptions(c.env.KV, userId, next);

  return c.json({ data: { registered: BoolFlag.TRUE } });
});

userPushRoutes.openapi(removePushRoute, async (c) => {
  // Format already enforced by UserIdParam (400 INVALID_USER_ID).
  const { id: userId } = c.req.valid("param");

  const authUserId = getAuthenticatedUserId(c);
  if (!authUserId) {
    return jsonError(c, 401, "UNAUTHORIZED", "Authentication required");
  }
  if (authUserId !== userId) {
    return jsonError(c, 403, "FORBIDDEN", "Cannot modify another user's data");
  }

  // No VAPID check: a user can still clear their own data after the keys are removed.
  const rateLimitResponse = await enforcePerUserRateLimit(c, {
    userId: authUserId,
    ...PUSH_SUBSCRIPTION_LIMIT,
  });
  if (rateLimitResponse) return rateLimitResponse;

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return jsonError(c, 400, "INVALID_JSON", "Request body must be valid JSON");
  }
  if (!isJsonObject(body)) {
    return jsonError(
      c,
      400,
      "INVALID_PAYLOAD",
      "Request body must be an object",
    );
  }

  const parsed = parseRemoveBody(body);
  if (!parsed.ok) {
    return jsonError(
      c,
      400,
      "INVALID_FIELDS",
      "endpoint must be a string of 1-2048 characters",
    );
  }

  const stored = await readPushSubscriptions(c.env.KV, userId, Date.now());
  const next = removeSubscription(stored, parsed.endpoint);
  // Write only when the endpoint was there: KV takes one write per second per key.
  if (next.subscriptions.length !== stored.subscriptions.length) {
    await putPushSubscriptions(c.env.KV, userId, next);
  }

  return c.json({ data: { removed: BoolFlag.TRUE } });
});
