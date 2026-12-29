import type { Ref } from "react";
import { BookOpen } from "lucide-react";
import { LazyCover } from "@/components/LazyCover";
import { SERIES_CARD_COVERS } from "moo-family-bookshelf-shared/familyShelf/series";
import { safeCoverUrl } from "moo-family-bookshelf-shared/safeUrl/safeCoverUrl";

export interface SeriesCardProps {
  title: string;
  /** Books the open series lists. */
  count: number;
  /** Front cover first; empty shows one blank cover. */
  coverUrls: string[];
  onOpen: () => void;
  buttonRef?: Ref<HTMLButtonElement>;
}

/** Layer box per number of covers, front cover first; later ones peek out above and to the right. */
const LAYER_CLASSES: Record<number, readonly string[]> = {
  1: ["inset-0"],
  2: [
    "bottom-0 left-0 h-[88%] w-[88%] z-[2]",
    "bottom-[12%] left-[12%] h-[88%] w-[88%] z-[1]",
  ],
  3: [
    "bottom-0 left-0 h-[80%] w-[80%] z-[3]",
    "bottom-[10%] left-[10%] h-[80%] w-[80%] z-[2]",
    "bottom-[20%] left-[20%] h-[80%] w-[80%] z-[1]",
  ],
};

/** One series on the family shelf: stacked covers, the series name and its book count. */
export function SeriesCard({
  title,
  count,
  coverUrls,
  onOpen,
  buttonRef,
}: SeriesCardProps) {
  const covers =
    coverUrls.length > 0 ? coverUrls.slice(0, SERIES_CARD_COVERS) : [""];

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={onOpen}
      className="flex h-full w-full flex-col rounded-lg border border-gray-100 bg-white p-2 text-left shadow-sm transition-shadow hover:shadow-md"
    >
      {/* `isolate` keeps the layers' z-index below the sticky borrow-failure notice. */}
      <span className="relative isolate block w-full aspect-[3/4]">
        {covers.map((url, index) => (
          <span
            key={url}
            className={`absolute block overflow-hidden rounded border border-white shadow ${LAYER_CLASSES[covers.length][index]}`}
          >
            <LazyCover
              src={safeCoverUrl(url)}
              alt=""
              className="h-full w-full object-cover"
              fallback={
                <span className="flex h-full w-full items-center justify-center bg-gray-100">
                  <BookOpen
                    size={32}
                    className="text-gray-300"
                    aria-hidden="true"
                  />
                </span>
              }
            />
          </span>
        ))}
      </span>
      <span className="mt-2 line-clamp-2 text-sm font-medium text-gray-900">
        {title}
      </span>
      <span className="mt-0.5 block text-xs text-gray-500">{count} 本</span>
    </button>
  );
}
