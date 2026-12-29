export interface BorrowFailedNoticeProps {
  /** Failure copy; empty renders nothing. */
  text: string;
  /** Attempt counter that identifies this failure. */
  attempt: number;
}

/** Alert banner for a failed borrow request on the family shelf. */
export function BorrowFailedNotice({ text, attempt }: BorrowFailedNoticeProps) {
  if (text === "") return null;

  // key = the attempt counter: an identical repeat failure would reuse the node and keep
  // role="alert" silent; a new key re-mounts the live region so it speaks.
  return (
    <div key={attempt} role="alert" className="moo-borrow-failed-notice">
      {text}
    </div>
  );
}
