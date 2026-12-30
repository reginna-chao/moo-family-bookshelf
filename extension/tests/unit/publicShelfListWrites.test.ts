import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  KV_WRITE_GAP_MS,
  SerialWriteQueue,
} from "moo-family-bookshelf-shared/async/serialWriteQueue";
import {
  publicShelfWrites,
  type PublicShelfWrites,
  type WriteShelf,
} from "moo-family-bookshelf-shared/publicShelf/listWrites";
import { isDefiniteRefusal } from "moo-family-bookshelf-shared/publicShelf/pendingEdits";
import { ApiClient, ApiError, BoolFlag, type PublicShelf } from "@/api/client";

/**
 * The four public-shelf writes (`shared/src/publicShelf/listWrites.ts`) with the real `ApiClient`
 * over a mocked `fetch`: a write that waited in the queue goes to the server it was made for, or
 * nowhere.
 *
 * The client reads its endpoint as it sends, so a shelf title and the ids of the picked books would
 * otherwise reach whichever server the client is on by then. Only the server counts: a renewed token
 * must not stop a write. The dialog around them: `PublicShareDialog.earlierWrites.test.tsx`.
 */

const SERVER_A = "https://a.example.com";
const SERVER_B = "https://b.example.com";
const USER_ID = "a".repeat(64);
const SHELVES_PATH = `/api/user/${USER_ID}/public-shelf`;

const SHELF: PublicShelf = {
  shelfId: "s1",
  shareToken: "tok-abc",
  title: "甲",
  expiresDays: 30,
  createdAt: 1_700_000_000_000,
  expiresAt: 1_700_000_000_000 + 30 * 86_400_000,
  selectionMode: "all-shared",
};

const WRITES = [
  {
    name: "a creation",
    method: "POST",
    path: SHELVES_PATH,
    send: (writes: PublicShelfWrites): Promise<unknown> =>
      writes.create({
        title: "新的",
        expiresDays: 30,
        selectionMode: "explicit",
        bookIds: ["b1"],
      }),
  },
  {
    name: "an update",
    method: "PUT",
    path: `${SHELVES_PATH}/s1`,
    send: (writes: PublicShelfWrites): Promise<unknown> =>
      writes.update("s1", { selectionMode: "explicit", bookIds: ["b1"] }),
  },
  {
    name: "a reset link",
    method: "POST",
    path: `${SHELVES_PATH}/s1/reset-token`,
    send: (writes: PublicShelfWrites): Promise<unknown> =>
      writes.resetToken("s1"),
  },
  {
    name: "a deletion",
    method: "DELETE",
    path: `${SHELVES_PATH}/s1`,
    send: (writes: PublicShelfWrites): Promise<unknown> => writes.remove("s1"),
  },
];

interface SentRequest {
  method: string | undefined;
  url: string;
  token: string | null;
}

/** Stub `fetch`: the first request waits for `answerFirst`, every other one is answered at once. */
function stubFetch() {
  const sent: SentRequest[] = [];
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const token = new Headers(init.headers).get("Authorization");
    sent.push({ method: init.method, url, token });
    if (sent.length === 1) await gate;
    return init.method === "DELETE"
      ? new Response(null, { status: 204 })
      : Response.json({ data: { shelf: SHELF } });
  });
  return { sent, answerFirst: () => open() };
}

/** The writes of a window open on server A, whose first one is still on the wire. */
async function holdFirstWrite() {
  const { sent, answerFirst } = stubFetch();
  const client = new ApiClient(SERVER_A);
  client.setAuthToken("token-1");
  const queue = new SerialWriteQueue({ gapMs: KV_WRITE_GAP_MS });
  const inTurn: WriteShelf = async <T>(
    _shelfId: string | null,
    send: () => Promise<T>,
  ) => (await queue.enqueue(send)) as T;
  const removedIds = new Set<string>();
  const bind = () => publicShelfWrites(client, USER_ID, inTurn, removedIds);
  const writes = bind();
  const first = writes.update("held", { title: "先送的" });
  await vi.advanceTimersByTimeAsync(0);
  expect(sent.map((r) => r.url)).toEqual([`${SERVER_A}${SHELVES_PATH}/held`]);
  /** Answer the first write, then let the gap before the next one pass. */
  const letNextGo = async () => {
    answerFirst();
    await vi.advanceTimersByTimeAsync(KV_WRITE_GAP_MS);
  };
  return { sent, client, writes, first, removedIds, bind, letNextGo };
}

describe("publicShelfWrites", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe.each(WRITES)("$name that waited in the queue", (write) => {
    it("is not sent at all once the client is on another server", async () => {
      const { sent, client, writes, first, removedIds, letNextGo } =
        await holdFirstWrite();
      const outcome = write.send(writes).catch((e: unknown) => e);
      client.setEndpoint(SERVER_B);
      client.setAuthToken(null);

      await letNextGo();

      expect(sent.filter((r) => r.url.startsWith(SERVER_B))).toEqual([]);
      expect(sent).toHaveLength(1);
      const error = await outcome;
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ code: "WRITE_SERVER_CHANGED" });
      expect(isDefiniteRefusal(error)).toBe(true);
      // The one already on the wire keeps its result, and nothing counts as deleted.
      await expect(first).resolves.toEqual(SHELF);
      expect(removedIds.size).toBe(0);
    });

    it("is sent with the new token after one was renewed on the same server", async () => {
      const { sent, client, writes, letNextGo } = await holdFirstWrite();
      const outcome = write.send(writes);
      client.setEndpoint(SERVER_A);
      client.setAuthToken("token-2");

      await letNextGo();
      await outcome;

      expect(sent.slice(1)).toEqual([
        {
          method: write.method,
          url: `${SERVER_A}${write.path}`,
          token: "Bearer token-2",
        },
      ]);
    });
  });

  /** A creation that asked for an access code, answered with `shelf`. */
  async function createWith(accessCodeEnabled: BoolFlag, shelf: object) {
    vi.stubGlobal("fetch", async () => Response.json({ data: { shelf } }));
    const inTurn: WriteShelf = (_shelfId, send) => send();
    const client = new ApiClient(SERVER_A);
    return publicShelfWrites(client, USER_ID, inTurn, new Set())
      .create({ title: "新的", expiresDays: 30, accessCodeEnabled })
      .catch((e: unknown) => e);
  }

  // The shelf exists by then, so it must not count as a refusal either.
  it.each([
    { name: "no code", shelf: SHELF },
    { name: "a code nobody can read", shelf: { ...SHELF, accessCode: "oops" } },
  ])(
    "never reports a creation that asked for a code and got $name as done",
    async ({ shelf }) => {
      const error = await createWith(BoolFlag.TRUE, shelf);

      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ code: "ACCESS_CODE_NOT_SET" });
      expect(isDefiniteRefusal(error)).toBe(false);
    },
  );

  it("resolves a creation that got its code, or never asked for one", async () => {
    const coded = { ...SHELF, accessCode: "K7MP3XQT" };

    await expect(createWith(BoolFlag.TRUE, coded)).resolves.toEqual(coded);
    await expect(createWith(BoolFlag.FALSE, SHELF)).resolves.toEqual(SHELF);
  });

  it("sends to the new server from a window opened after the switch", async () => {
    const { sent, client, bind, letNextGo } = await holdFirstWrite();
    client.setEndpoint(SERVER_B);
    client.setAuthToken("token-b");
    const outcome = bind().resetToken("s1");

    await letNextGo();
    await outcome;

    expect(sent.slice(1).map((r) => r.url)).toEqual([
      `${SERVER_B}${SHELVES_PATH}/s1/reset-token`,
    ]);
  });
});
