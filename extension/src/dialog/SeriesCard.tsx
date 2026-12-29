import type { Ref } from "react";
import { SERIES_CARD_COVERS } from "moo-family-bookshelf-shared/familyShelf/series";
import { safeCoverUrl } from "moo-family-bookshelf-shared/safeUrl/safeCoverUrl";
import { LazyCover } from "./LazyCover";

export interface SeriesCardProps {
  title: string;
  /** Books the open series lists. */
  count: number;
  /** Front cover first; empty shows one blank cover. */
  coverUrls: string[];
  onOpen: () => void;
  buttonRef?: Ref<HTMLButtonElement>;
}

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
      className="moo-series-card"
    >
      <span
        className={`moo-series-card__covers moo-series-card__covers--${covers.length}`}
      >
        {covers.map((url) => (
          <span key={url} className="moo-series-card__layer">
            {/* width/height are unused: the className owns the size. */}
            <LazyCover
              src={safeCoverUrl(url)}
              alt=""
              width={120}
              height={160}
              className="moo-series-card__cover"
              fallback={<span className="moo-series-card__cover-fallback" />}
            />
          </span>
        ))}
      </span>
      <span className="moo-series-card__info">
        <span className="moo-series-card__title">{title}</span>
        <span className="moo-series-card__count">{count} 本</span>
      </span>
    </button>
  );
}
