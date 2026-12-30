import React, { useState, type ReactNode } from "react";

export interface LazyCoverProps {
  src: string;
  alt: string;
  className?: string;
  fallback: ReactNode;
}

type LoadStatus = "loading" | "loaded" | "error";

function CoverImage({ src, alt, className, fallback }: LazyCoverProps) {
  const [status, setStatus] = useState<LoadStatus>("loading");

  if (!src) return <>{fallback}</>;

  if (status === "error") return <>{fallback}</>;

  return (
    <div className={`relative ${className ?? ""}`}>
      {status === "loading" && (
        <div
          className="absolute inset-0 bg-gray-100 rounded-[inherit]"
          aria-hidden="true"
        />
      )}
      <img
        src={src}
        alt={alt}
        loading="lazy"
        decoding="async"
        onLoad={() => setStatus("loaded")}
        onError={() => setStatus("error")}
        className={`${className ?? ""} transition-opacity duration-200 ${
          status === "loaded" ? "opacity-100" : "opacity-0"
        }`}
      />
    </div>
  );
}

// Keyed by `src`: a card can stay mounted while its cover URL changes, and each URL must start
// from "loading" with its own <img>, so a late event of the old image cannot mark the new one.
export const LazyCover = React.memo(function LazyCover(props: LazyCoverProps) {
  return <CoverImage key={props.src} {...props} />;
});
