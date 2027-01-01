import type { BatchNoticeInput } from "./useBatchBorrowDialog";

export type BatchNoticeProps = BatchNoticeInput;

/** Result of a batch action. The caller keys it by `notice.key`, so a repeated text is read out again. */
export function BatchNotice({ tone, text }: BatchNoticeProps) {
  return (
    <div role="status" className={`moo-batch-notice moo-batch-notice--${tone}`}>
      {text}
    </div>
  );
}
