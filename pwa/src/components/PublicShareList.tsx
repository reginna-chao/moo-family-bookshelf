import { useId } from "react";
import { BookOpen, Check, Plus } from "lucide-react";
import type { RefusedReopen } from "moo-family-bookshelf-shared/publicShelf/listState";
import type { BookEntry, PublicShelf } from "@/api/client";
import { PublicShareCard } from "@/components/PublicShareCard";
import { PublicShareEmpty } from "@/components/PublicShareNotices";
import { BUTTON_SM, PRIMARY } from "@/components/publicShareStyles";

export interface PublicShareListProps {
  shelves: PublicShelf[];
  books: BookEntry[];
  maxShelves: number;
  /** False = a server that predates multiple shelves. */
  canPick: boolean;
  /** The cards may be out of date, so none can be acted on; creating a shelf does not depend on them. */
  locked: boolean;
  /** The shelf just created, marked until the user leaves the list. */
  freshShelfId: string | null;
  /** Shelves whose reopening has not ended yet. */
  reopening: readonly string[];
  refusedReopens: readonly RefusedReopen[];
  linkFor: (shareToken: string) => string;
  onCreate: () => void;
  onEdit: (shelfId: string) => void;
  onReopen: (shelf: PublicShelf) => Promise<void>;
}

const OLD_SERVER_NOTE = "伺服器更新後才能建立多份書單。";

export function PublicShareList({
  shelves,
  books,
  maxShelves,
  canPick,
  locked,
  freshShelfId,
  reopening,
  refusedReopens,
  linkFor,
  onCreate,
  onEdit,
  onReopen,
}: PublicShareListProps) {
  const fullNoteId = useId();
  const isFull = shelves.length >= maxShelves;

  if (shelves.length === 0) {
    const limit = canPick
      ? `最多可以建立 ${maxShelves} 份。`
      : `目前只能建立 1 份，${OLD_SERVER_NOTE}`;
    return (
      <PublicShareEmpty
        icon={<BookOpen size={32} aria-hidden="true" />}
        title="還沒有分享書單"
        text={`建立書單後會得到一個連結，傳給朋友就能看，不用登入。${limit}`}
        action={
          <button
            type="button"
            onClick={onCreate}
            className={`${BUTTON_SM} ${PRIMARY}`}
          >
            <Plus size={14} aria-hidden="true" />
            建立書單
          </button>
        }
      />
    );
  }

  return (
    <>
      {freshShelfId !== null && (
        <div
          role="status"
          className="mb-3 flex gap-2 rounded-lg bg-green-100 px-3 py-2.5 text-[13px] leading-[1.55] text-green-800"
        >
          <Check size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
          <p>書單建立好了，複製連結就能分享。</p>
        </div>
      )}
      <div className="mb-3 flex items-center justify-between gap-3">
        <span className="text-[13px] tabular-nums text-gray-600">
          已建立{" "}
          <strong className="font-semibold text-gray-900">
            {shelves.length} / {maxShelves}
          </strong>{" "}
          份書單
        </span>
        <button
          type="button"
          onClick={onCreate}
          disabled={isFull}
          aria-describedby={isFull ? fullNoteId : undefined}
          className={`${BUTTON_SM} ${PRIMARY}`}
        >
          <Plus size={14} aria-hidden="true" />
          建立書單
        </button>
      </div>
      {isFull && (
        <p id={fullNoteId} className="mb-3 text-[13px] text-amber-800">
          {canPick
            ? `最多 ${maxShelves} 份，現在已經滿了。想建立新的，請先到「編輯」關閉或刪除一份。`
            : OLD_SERVER_NOTE}
        </p>
      )}
      <ul className="flex flex-col gap-2">
        {shelves.map((shelf) => (
          <PublicShareCard
            key={shelf.shelfId}
            shelf={shelf}
            books={books}
            link={linkFor(shelf.shareToken)}
            locked={locked}
            fresh={shelf.shelfId === freshShelfId}
            reopening={reopening.includes(shelf.shelfId)}
            refusal={
              refusedReopens.find((r) => r.shelfId === shelf.shelfId)
                ?.message ?? ""
            }
            onEdit={() => onEdit(shelf.shelfId)}
            onReopen={() => void onReopen(shelf)}
          />
        ))}
      </ul>
    </>
  );
}
