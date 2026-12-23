// Next.js cuma bisa inline NEXT_PUBLIC_* ke bundle browser kalau aksesnya STATIS
// (process.env.NEXT_PUBLIC_X literal). Akses dinamis (process.env[name] pakai
// variabel, kayak requireEnv di service backend) gak kebaca sama static analysis-nya
// Next.js -- di server jalan normal (Node.js beneran), tapi di browser jadi undefined.
function requireStatic(name: string, value: string | undefined): string {
  if (!value) {
    throw new Error(`Env var ${name} wajib diisi (lihat .env.local.example)`);
  }
  return value;
}

export const API_URL = requireStatic("NEXT_PUBLIC_API_URL", process.env.NEXT_PUBLIC_API_URL);
export const API_TOKEN = requireStatic("NEXT_PUBLIC_API_TOKEN", process.env.NEXT_PUBLIC_API_TOKEN);

export function wsUrl(): string {
  return API_URL.replace(/^http/, "ws") + "/ws?token=" + encodeURIComponent(API_TOKEN);
}
