import { afterEach, beforeEach, vi, type Mock } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  type RenderOptions,
} from "@testing-library/react";
import type {
  CreatePublicShelfBody,
  UpdatePublicShelfBody,
} from "moo-family-bookshelf-shared/api/types";
import { publicShelfWriteQueue } from "moo-family-bookshelf-shared/publicShelf/writeQueue";
import {
  ApiError,
  BoolFlag,
  type ApiClient,
  type BookEntry,
  type PublicShelf,
} from "@/api/client";
import { PublicShareDialog } from "@/dialog/PublicShareDialog";

/** Shaped like a real id: the PWA client refuses any other. */
export const USER_ID = "a".repeat(64);
const DAY_MS = 86_400_000;

/** The server every fake client is on until a test moves it. */
export const SERVER_A = "https://a.example.com";
export const SERVER_B = "https://b.example.com";

/** The least time between one write's reply and the next write (`KV_WRITE_GAP_MS`), as a literal. */
export const WRITE_GAP_MS = 1100;

/** Where the next test's fake clock starts; it only ever moves forward. */
let clock = Date.UTC(2030, 0, 1);

/**
 * Fake timers for a suite that sends public-shelf writes, plus the isolation of
 * `publicShelfWriteQueue`, which is one module-level queue for the whole file.
 *
 * After each test everything still queued is run dry (an unanswered request
 * leaves by the queue's own 30 s timeout), and the next test's clock starts a
 * minute later: the queue remembers the time of its last reply, so a clock that
 * jumped back would hold the next test's first write.
 */
export function installShelfClock(): void {
  beforeEach(() => {
    vi.useFakeTimers({ now: clock });
  });
  afterEach(async () => {
    cleanup();
    let idle = false;
    void publicShelfWriteQueue.idle().then(() => {
      idle = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 20 && !idle; i++) {
      await vi.advanceTimersByTimeAsync(30_000 + WRITE_GAP_MS);
    }
    clock = Date.now() + 60_000;
    vi.useRealTimers();
    if (!idle) throw new Error("a public-shelf write leaked out of this test");
  });
}

/** Let `ms` pass on the fake clock and flush what follows from it. */
export async function settle(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

export function makeBook(
  bookId: string,
  overrides: Partial<BookEntry> = {},
): BookEntry {
  return {
    bookId,
    title: `書 ${bookId}`,
    author: `作者 ${bookId}`,
    isbn: "",
    coverUrl: "",
    readmooUrl: "",
    category: "",
    isShared: BoolFlag.TRUE,
    ...overrides,
  };
}

/** A live 30-day shelf unless overridden; call it inside a test, on the fake clock. */
export function makeShelf(overrides: Partial<PublicShelf> = {}): PublicShelf {
  return {
    shelfId: "shelf-1",
    shareToken: "tok-abc",
    title: "小明 的公開書櫃",
    expiresDays: 30,
    createdAt: Date.now() - DAY_MS,
    expiresAt: Date.now() + 29 * DAY_MS,
    selectionMode: "all-shared",
    ...overrides,
  };
}

/** A shelf that ran out yesterday. */
export function makeExpiredShelf(
  overrides: Partial<PublicShelf> = {},
): PublicShelf {
  return makeShelf({
    createdAt: Date.now() - 31 * DAY_MS,
    expiresAt: Date.now() - DAY_MS,
    ...overrides,
  });
}

/** What the server stores after `body`: the expiry is recomputed only when `expiresDays` was sent, and
 *  switching the access code on keeps a code the shelf already has. */
export function applyUpdate(
  shelf: PublicShelf,
  body: UpdatePublicShelfBody,
  newCode = "K7MP3XQT",
): PublicShelf {
  const { accessCodeEnabled, ...change } = body;
  const next: PublicShelf = { ...shelf, ...change };
  if (accessCodeEnabled === BoolFlag.TRUE) next.accessCode ??= newCode;
  if (accessCodeEnabled === BoolFlag.FALSE) delete next.accessCode;
  if (body.title !== undefined) next.title = body.title.trim();
  if (body.selectionMode === "all-shared") delete next.bookIds;
  if (body.expiresDays !== undefined) {
    next.expiresAt =
      body.expiresDays === null ? null : Date.now() + body.expiresDays * DAY_MS;
  }
  return next;
}

export interface ShelfServerOptions {
  shelves?: PublicShelf[];
  books?: BookEntry[];
  /** `null` = a server that predates multiple shelves and sends no limit. */
  maxShelves?: number | null;
  /** True = the server checks access codes, and says so. An older one ignores `accessCodeEnabled`, while
   *  a code stored earlier still comes back in every reply. */
  accessCodes?: boolean;
}

/** Stateful stand-in for the API: every write is applied and echoed back whole, so a frozen reply
 *  cannot fake a divergence into (or out of) existence. `client` is the same object, typed. */
export function createShelfServer({
  shelves = [],
  books = [makeBook("b1"), makeBook("b2")],
  maxShelves = 5,
  accessCodes = false,
}: ShelfServerOptions = {}) {
  let stored = [...shelves];
  let created = 0;
  let codes = 0;
  let checksCodes = accessCodes;
  let endpoint = SERVER_A;

  const change = (shelfId: string, next: (s: PublicShelf) => PublicShelf) => {
    const shelf = stored.find((s) => s.shelfId === shelfId);
    if (!shelf) throw new ApiError("SHELF_NOT_FOUND", "shelf not found");
    const updated = next(shelf);
    stored = stored.map((s) => (s === shelf ? updated : s));
    return { shelf: updated };
  };

  /** The codes handed out are `NEWCDE22`, `NEWCDE23`, … */
  const nextCode = () => `NEWCDE${22 + codes++}`;
  const store = (shelf: PublicShelf, body: UpdatePublicShelfBody) => {
    const { accessCodeEnabled, ...rest } = body;
    if (!checksCodes) return applyUpdate(shelf, rest);
    return accessCodeEnabled === BoolFlag.TRUE
      ? applyUpdate(shelf, body, nextCode())
      : applyUpdate(shelf, body);
  };

  const api = {
    /** The server is replaced by a version that knows nothing about access codes. */
    rollBackAccessCodes: () => {
      checksCodes = false;
    },
    getEndpoint: () => endpoint,
    setEndpoint: (url: string) => {
      endpoint = url;
    },
    listPublicShelves: vi.fn(async () => ({
      shelves: stored,
      ...(maxShelves !== null && { maxShelves }),
      ...(checksCodes && { accessCodeSupported: BoolFlag.TRUE }),
    })),
    getPersonalBooks: vi.fn(async (): Promise<unknown> => ({
      data: { books },
    })),
    createPublicShelf: vi.fn(
      async (_userId: string, body: CreatePublicShelfBody) => {
        created += 1;
        const { title, expiresDays, accessCodeEnabled, ...picks } = body;
        const shelf = store(
          makeShelf({
            shelfId: `created-${created}`,
            shareToken: `tok-created-${created}`,
            createdAt: Date.now(),
            ...picks,
          }),
          { title, expiresDays, accessCodeEnabled },
        );
        stored = [...stored, shelf];
        return { shelf };
      },
    ),
    updatePublicShelf: vi.fn(
      async (_userId: string, shelfId: string, body: UpdatePublicShelfBody) =>
        change(shelfId, (shelf) => store(shelf, body)),
    ),
    resetPublicShelfToken: vi.fn(async (_userId: string, shelfId: string) =>
      change(shelfId, (shelf) => ({
        ...shelf,
        shareToken: "tok-new",
        ...(checksCodes &&
          shelf.accessCode !== undefined && { accessCode: nextCode() }),
      })),
    ),
    deletePublicShelf: vi.fn(async (_userId: string, shelfId: string) => {
      stored = stored.filter((s) => s.shelfId !== shelfId);
    }),
    getPublicShelfUrl: vi.fn((token: string) => publicUrl(token)),
  };
  return { ...api, client: api as unknown as ApiClient };
}

export type ShelfServer = ReturnType<typeof createShelfServer>;

/** The link the dialog shows for a share token. */
export function publicUrl(token: string): string {
  return `https://pwa.example/public/${token}`;
}

/** One request that reached the fetch of `serveOverFetch`. */
export interface SentRequest {
  method: string;
  url: string;
  /** The `Authorization` header, `null` when the request carried none. */
  token: string | null;
}

/**
 * Answer a real `ApiClient` out of `server`, whichever host it calls, so
 * `holdNext` on the server's mocks also holds a real request. Returns the
 * requests received so far; the caller ends it with `vi.unstubAllGlobals()`.
 */
export function serveOverFetch(server: ShelfServer): SentRequest[] {
  const requests: SentRequest[] = [];
  const answer = async (method: string, path: string, body: string) => {
    const [, , , user, resource, shelfId] = path.split("/");
    if (resource === "books") return server.getPersonalBooks();
    if (method === "GET") return { data: await server.listPublicShelves() };
    if (method === "PUT") {
      const update = JSON.parse(body) as UpdatePublicShelfBody;
      return { data: await server.updatePublicShelf(user, shelfId, update) };
    }
    if (method === "POST" && shelfId === undefined) {
      const creation = JSON.parse(body) as CreatePublicShelfBody;
      return { data: await server.createPublicShelf(user, creation) };
    }
    throw new Error(`serveOverFetch has no route for ${method} ${path}`);
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const headers = new Headers(init.headers);
    requests.push({ method, url, token: headers.get("Authorization") });
    return Response.json(
      await answer(method, new URL(url).pathname, String(init.body)),
    );
  });
  return requests;
}

/** Hold a mock's next call until the test answers it: `pass` runs the mock's own implementation,
 *  `fail` refuses with `reason`. */
export function holdNext<Args extends unknown[], R>(
  mock: Mock<(...args: Args) => Promise<R>>,
) {
  const answer = mock.getMockImplementation();
  if (!answer) throw new Error("holdNext needs a mock with an implementation");
  let open: () => void = () => undefined;
  let refuse: (reason: unknown) => void = () => undefined;
  const gate = new Promise<void>((resolve, reject) => {
    open = resolve;
    refuse = reject;
  });
  mock.mockImplementationOnce(async (...args: Args) => {
    await gate;
    return answer(...args);
  });
  return {
    pass: async () => {
      open();
      await settle();
    },
    fail: async (reason: unknown) => {
      refuse(reason);
      await settle();
    },
  };
}

/** Carry out a mock's next call but lose its reply: it rejects with `reason`, or never answers for `null`. */
export function loseReply<Args extends unknown[], R>(
  mock: Mock<(...args: Args) => Promise<R>>,
  reason: ApiError | null = new ApiError("NETWORK_ERROR", "reply lost"),
): void {
  const answer = mock.getMockImplementation();
  if (!answer) throw new Error("loseReply needs a mock with an implementation");
  mock.mockImplementationOnce(async (...args: Args) => {
    await answer(...args);
    if (reason === null) return new Promise<R>(() => undefined);
    throw reason;
  });
}

/** Render the dialog on the list screen, its first load settled. */
export async function openDialog(
  server: Pick<ShelfServer, "client">,
  options?: Pick<RenderOptions, "container">,
) {
  const onClose = vi.fn();
  const ui = (id: string, client = server.client) => (
    <PublicShareDialog
      userId={id}
      apiClient={client}
      defaultDisplayName="小明"
      onClose={onClose}
    />
  );
  const view = render(ui(USER_ID), options);
  await settle();
  return {
    onClose,
    unmount: view.unmount,
    switchUser: async (id: string) => {
      view.rerender(ui(id));
      await settle();
    },
    switchClient: async (client: ApiClient) => {
      view.rerender(ui(USER_ID, client));
      await settle();
    },
  };
}

export function button(name: string | RegExp): HTMLElement {
  return screen.getByRole("button", { name });
}

/** Click a control and flush what follows; the gate is a synchronous `getBy` (fake timers). */
export async function press(target: string | RegExp | HTMLElement) {
  fireEvent.click(target instanceof HTMLElement ? target : button(target));
  await settle();
}

export async function openEdit(title: string): Promise<void> {
  await press(`編輯「${title}」`);
}

export function titleInput(): HTMLElement {
  return screen.getByLabelText("書單名稱");
}

export function typeTitle(value: string): void {
  fireEvent.change(titleInput(), { target: { value } });
}

/** Pick an expiry; `"null"` is 永久. */
export async function chooseExpiry(value: string): Promise<void> {
  fireEvent.change(screen.getByRole("combobox"), { target: { value } });
  await settle();
}

export function sourceRadio(name: RegExp): HTMLElement {
  return screen.getByRole("radio", { name });
}

/** The list card of a shelf. */
export function cardOf(title: string): HTMLElement {
  const card = screen.getByText(title).closest("li");
  if (!card) throw new Error(`no card for ${title}`);
  return card;
}
