/** `GET /api/user/:id/borrowed-books` — ids of the books the caller has borrowed. Written in the background by
 *  `services/borrowedBooks.ts`, never by a client. */
import { OpenAPIHono, createRoute } from "@hono/zod-openapi";
import type { Env } from "../utils/env";
import { readBorrowedBooks } from "../kv/borrowedBooks";
import { getAuthenticatedUserId } from "../middleware/auth";
import { defaultHook, jsonRes } from "../utils/openapi";
import { jsonError } from "../utils/errors";
import { UserIdParam } from "../schemas/common";

export const userBorrowedBooksRoutes = new OpenAPIHono<{ Bindings: Env }>({
  defaultHook,
});

const getBorrowedBooksRoute = createRoute({
  method: "get",
  path: "/{id}/borrowed-books",
  tags: ["User"],
  summary: "Get the ids of the books the caller has borrowed",
  description:
    "Return `bookIds`: every book lent to the caller that the server " +
    "remembers, oldest first, at most 2000. It outlives the borrow history " +
    "cap and leaving a family. No record returns `[]`. The handler never " +
    "answers 404, so a 404 means the Worker predates this route.",
  request: {
    params: UserIdParam,
  },
  responses: {
    200: jsonRes("Borrowed book ids"),
    400: jsonRes("Invalid request"),
    401: jsonRes("Unauthorized"),
    403: jsonRes("Forbidden"),
  },
});

userBorrowedBooksRoutes.openapi(getBorrowedBooksRoute, async (c) => {
  // Format already enforced by UserIdParam (400 INVALID_USER_ID).
  const { id: userId } = c.req.valid("param");

  const authUserId = getAuthenticatedUserId(c);
  if (!authUserId) {
    return jsonError(c, 401, "UNAUTHORIZED", "Authentication required");
  }
  if (authUserId !== userId) {
    return jsonError(c, 403, "FORBIDDEN", "Cannot access another user's data");
  }

  // No record or a corrupt one reads as `[]`: clients take a 404 to mean "route missing".
  const bookIds = await readBorrowedBooks(c.env.KV, userId);
  return c.json({ data: { bookIds } });
});
