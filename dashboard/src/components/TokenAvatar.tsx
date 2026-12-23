"use client";

import { useState } from "react";

export function TokenAvatar({ imageUri, symbol, size = "md" }: { imageUri: string | null; symbol?: string | null; size?: "sm" | "md" }) {
  const [failed, setFailed] = useState(false);
  const dimensions = size === "sm" ? "h-7 w-7 text-[10px]" : "h-9 w-9 text-xs";
  if (imageUri && !failed) {
    return <img src={imageUri} alt={symbol ? `${symbol} token logo` : "Token logo"} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} className={`${dimensions} shrink-0 rounded-full border border-zinc-700 bg-zinc-900 object-cover`} />;
  }
  return <span aria-hidden="true" className={`${dimensions} inline-flex shrink-0 items-center justify-center rounded-full border border-zinc-700 bg-zinc-800 font-semibold text-zinc-400`}>{symbol?.slice(0, 2).toUpperCase() || "?"}</span>;
}
