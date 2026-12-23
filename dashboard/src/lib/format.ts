export function formatSol(value: number | null | undefined, decimals = 4): string {
  if (value === null || value === undefined) return "-";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(decimals)} SOL`;
}

export function formatPct(value: number | null | undefined, decimals = 1): string {
  if (value === null || value === undefined) return "-";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(decimals)}%`;
}

export function formatNumber(value: number | null | undefined, decimals = 2): string {
  if (value === null || value === undefined) return "-";
  return value.toLocaleString("en-US", { maximumFractionDigits: decimals });
}

export function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined) return "-";
  return `$${value.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

// Umur relatif dari sebuah timestamp ke sekarang, format singkat (buat kolom
// "umur" di live feed & badge waktu di tabel lain).
export function formatAge(iso: string | Date): string {
  const then = new Date(iso).getTime();
  const diffMs = Date.now() - then;
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return "baru saja";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}j ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return `${days}h ${hours % 24}j`;
}

export function formatDateTime(iso: string | Date): string {
  return new Date(iso).toLocaleString("id-ID", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export function pnlColorClass(value: number | null | undefined): string {
  if (value === null || value === undefined) return "text-zinc-400";
  return value > 0 ? "text-emerald-400" : value < 0 ? "text-red-400" : "text-zinc-400";
}
