export interface BorrowFailedNoticeProps {
  /** Failure copy; empty renders nothing. */
  text: string;
  /** Attempt counter that identifies this failure. */
  attempt: number;
}

/**
 * Alert banner for a failed borrow request on the family shelf.
 *
 * The request was never created, so the borrow page will never explain
 * this failure — role="alert", not "status". Clears on the next
 * successful borrow. Sticky against the <main> scrollport in App.tsx so
 * it stays on screen when the failure happens deep in a long shelf.
 * z-[1] = above the book rows' `relative` cover wrappers (z-index auto,
 * later in tree order); must stay below FloatingActionBar (z-30) and
 * every dropdown / modal / portalled overflow menu (z-50).
 * key = the attempt counter: failing the same way twice writes the same
 * text, and a reused node means role="alert" stays silent and nothing on
 * screen moves. A new key re-mounts the live region so it speaks.
 */
export function BorrowFailedNotice({ text, attempt }: BorrowFailedNoticeProps) {
  if (text === "") return null;

  return (
    <div
      key={attempt}
      role="alert"
      className="moo-borrow-failed-flash sticky top-0 z-[1] mb-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs leading-snug text-red-700"
    >
      {text}
    </div>
  );
}
