import { BookOpen } from "lucide-react";
import { BATCH_SKIP_REASON_TEXT } from "moo-family-bookshelf-shared/borrow/batchMessages";
import type { BatchBorrowPlan } from "moo-family-bookshelf-shared/familyShelf/batchActions";
import { safeCoverUrl } from "moo-family-bookshelf-shared/safeUrl/safeCoverUrl";
import { LazyCover } from "@/components/LazyCover";
import type { BookWithMember } from "@/hooks/useFamilyShelfBooks";

export type BatchBorrowListProps = Pick<
  BatchBorrowPlan<BookWithMember>,
  "toSend" | "skipped"
>;

function SendRow({ book, owner }: BatchBorrowListProps["toSend"][number]) {
  return (
    <li className="flex items-center gap-3 py-2">
      <LazyCover
        src={safeCoverUrl(book.coverUrl)}
        alt=""
        className="h-[54px] w-10 flex-shrink-0 rounded object-cover"
        fallback={
          <div className="flex h-[54px] w-10 flex-shrink-0 items-center justify-center rounded bg-gray-100">
            <BookOpen size={18} className="text-gray-300" aria-hidden="true" />
          </div>
        }
      />
      <div className="min-w-0 flex-1">
        <p
          title={book.title}
          className="line-clamp-2 break-words text-sm font-medium text-gray-900"
        >
          {book.title}
        </p>
        <p className="truncate text-xs text-gray-500">{book.author}</p>
      </div>
      <span className="max-w-[40%] break-words rounded-xl bg-blue-50 px-1.5 py-0.5 text-xs text-blue-500">
        {owner.memberName}
      </span>
    </li>
  );
}

function SkippedRow({ book, reason }: BatchBorrowListProps["skipped"][number]) {
  return (
    <li className="flex items-center justify-between gap-3 py-1 text-xs">
      <span
        title={book.title}
        className="line-clamp-2 min-w-0 break-words text-gray-700"
      >
        {book.title}
      </span>
      <span className="flex-shrink-0 text-gray-500">
        {BATCH_SKIP_REASON_TEXT.get(reason)}
      </span>
    </li>
  );
}

/** The books a batch borrow is about to request, and the ticked ones it leaves out. */
export function BatchBorrowList({ toSend, skipped }: BatchBorrowListProps) {
  // One book and nothing left out: the window's title already says it all.
  const showHeading = toSend.length > 1 || skipped.length > 0;
  return (
    <>
      {showHeading && (
        <h4 className="text-xs font-semibold text-gray-500">將送出申請</h4>
      )}
      <ul>
        {toSend.map((item) => (
          <SendRow key={item.book.bookId} {...item} />
        ))}
      </ul>
      {skipped.length > 0 && (
        <div className="mt-2 rounded-lg bg-gray-100 px-3 py-2">
          <h4 className="mb-1 text-xs font-semibold text-gray-500">
            不會送出（{skipped.length} 本）
          </h4>
          <ul>
            {skipped.map((item) => (
              <SkippedRow key={item.book.bookId} {...item} />
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
