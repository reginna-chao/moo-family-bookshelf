import { BATCH_SKIP_REASON_TEXT } from "moo-family-bookshelf-shared/borrow/batchMessages";
import type { BatchBorrowPlan } from "moo-family-bookshelf-shared/familyShelf/batchActions";
import { safeCoverUrl } from "moo-family-bookshelf-shared/safeUrl/safeCoverUrl";
import { LazyCover } from "./LazyCover";
import type { FamilyShelfBook } from "./useFamilyShelfBooks";

export interface BatchBorrowListProps {
  toSend: BatchBorrowPlan<FamilyShelfBook>["toSend"];
  skipped: BatchBorrowPlan<FamilyShelfBook>["skipped"];
}

/** What a batch borrow will send, and the ticked books it leaves out with the reason. */
export function BatchBorrowList({ toSend, skipped }: BatchBorrowListProps) {
  // One book and nothing left out: the window's title already says it.
  const showHeading = toSend.length !== 1 || skipped.length > 0;
  return (
    <div className="moo-batch-borrow__body">
      {showHeading && <h4 className="moo-batch-borrow__heading">將送出申請</h4>}
      <ul className="moo-batch-borrow__list">
        {toSend.map(({ book, owner }) => (
          <li key={book.bookId} className="moo-batch-borrow__row">
            <LazyCover
              src={safeCoverUrl(book.coverUrl)}
              alt=""
              width={40}
              height={60}
              className="moo-batch-borrow__cover"
              fallback={<div className="moo-batch-borrow__cover-fallback" />}
            />
            <div className="moo-batch-borrow__info">
              <div title={book.title} className="moo-batch-borrow__title">
                {book.title}
              </div>
              {book.author && (
                <div className="moo-batch-borrow__author">{book.author}</div>
              )}
            </div>
            <span className="moo-batch-borrow__owner">{owner.memberName}</span>
          </li>
        ))}
      </ul>
      {skipped.length > 0 && (
        <div className="moo-batch-borrow__skipped">
          <h4 className="moo-batch-borrow__heading">
            不會送出（{skipped.length} 本）
          </h4>
          <ul className="moo-batch-borrow__list">
            {skipped.map(({ book, reason }) => (
              <li key={book.bookId} className="moo-batch-borrow__skipped-row">
                <span title={book.title} className="moo-batch-borrow__title">
                  {book.title}
                </span>
                <span className="moo-batch-borrow__reason">
                  {BATCH_SKIP_REASON_TEXT.get(reason)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
