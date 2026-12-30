import { useState } from "react";
import type { BookEntry } from "@/api/client";
import { safeCoverUrl } from "moo-family-bookshelf-shared/safeUrl/safeCoverUrl";

export interface PublicShelfBookCardProps {
  book: BookEntry;
}

export function PublicShelfBookCard({ book }: PublicShelfBookCardProps) {
  const [imgError, setImgError] = useState(false);
  // Someone else's server data on a no-login page: drop off-whitelist covers, and omit the `<img>`
  // (not src="") so no request is issued and the title placeholder shows at once.
  const coverUrl = safeCoverUrl(book.coverUrl);
  const showCover = coverUrl !== "" && !imgError;

  return (
    <a
      href={`https://readmoo.com/book/${book.bookId}`}
      target="_blank"
      rel="noopener noreferrer"
      className="block rounded-lg border border-gray-100 overflow-hidden hover:shadow-md transition-shadow bg-white"
    >
      <div className="aspect-[3/4] bg-gray-100 relative">
        {showCover ? (
          <img
            src={coverUrl}
            alt={book.title}
            loading="lazy"
            className="w-full h-full object-cover"
            onError={() => setImgError(true)}
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center p-2 bg-gray-50">
            <span className="text-xs text-gray-400 text-center line-clamp-3">
              {book.title}
            </span>
          </div>
        )}
      </div>
      <div className="p-2">
        <p className="text-sm font-medium text-gray-800 line-clamp-2 leading-tight">
          {book.title}
        </p>
        <p className="text-xs text-gray-500 mt-0.5 truncate">{book.author}</p>
      </div>
    </a>
  );
}
