// 12. Observability. Tag structured log -- dipanggil HANYA saat ada kejadian
// (kandidat terdeteksi, discore, direject, entry, exit). Non-kandidat TIDAK
// pernah dilog di sini supaya tidak spam (lihat rules/pipeline.ts -- kalau
// candidateDetected=false, worker tidak memanggil fungsi log apa pun).
//
// PENTING (CLAUDE.md): sistem ini rule-based deterministik, BUKAN AI. Jangan
// pernah ganti tag/istilah di sini jadi menyiratkan "AI" melakukan keputusan.

/* eslint-disable no-console */

export function logA1Detected(payload: Record<string, unknown>): void {
  console.log("[A1_DETECTED]", JSON.stringify(payload));
}

export function logA1Scored(payload: Record<string, unknown>): void {
  console.log("[A1_SCORED]", JSON.stringify(payload));
}

export function logA1Rejected(payload: Record<string, unknown>): void {
  console.log("[A1_REJECTED]", JSON.stringify(payload));
}

export function logA1PaperEntry(payload: Record<string, unknown>): void {
  console.log("[A1_PAPER_ENTRY]", JSON.stringify(payload));
}

export function logA1PaperExit(payload: Record<string, unknown>): void {
  console.log("[A1_PAPER_EXIT]", JSON.stringify(payload));
}
