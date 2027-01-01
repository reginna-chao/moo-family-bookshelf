import React from "react";

export interface BorrowControlProps {
  showBorrowButton: boolean;
  borrowRequestPending: boolean;
  onBorrowClick?: () => void;
}

/** Left-side borrow control in the action row. Renders nothing when not borrowable. */
export function BorrowControl({
  showBorrowButton,
  borrowRequestPending,
  onBorrowClick,
}: BorrowControlProps) {
  if (!showBorrowButton) return null;
  const handleClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!borrowRequestPending && onBorrowClick) onBorrowClick();
  };
  const className = borrowRequestPending
    ? "moo-button moo-borrow-btn moo-borrow-btn--pending"
    : "moo-button moo-borrow-btn";
  return (
    <button
      type="button"
      disabled={borrowRequestPending}
      onClick={handleClick}
      className={className}
    >
      {borrowRequestPending ? "申請中" : "申請借閱"}
    </button>
  );
}
