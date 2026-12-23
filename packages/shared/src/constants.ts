// Konstanta lintas service. Program ID Solana mainnet-beta yang dipakai collector
// untuk mendeteksi token baru & migrasi pool.

export const PUMPFUN_PROGRAM_ID = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
export const RAYDIUM_AMM_V4_PROGRAM_ID = "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8";
// PumpSwap (pump.fun's own AMM, distinct from the bonding-curve program above) --
// verified in Stage 5A research two independent ways: (1) named in Solana
// Tracker's technical documentation of PumpSwap's Buy/Sell Anchor instruction
// discriminators, and (2) confirmed against a real, finalized mainnet
// transaction (signature
// 3w657CCzH5WpwkY7FrxKCeAp5sChjfU4ayQqXwnNN7nCVGCvX2u99i9KhhYRyPr3D5AnEFzuGKrBF6djtN6tQAAG,
// slot 447297483) fetched read-only via getTransaction, showing real
// "Program log: Instruction: Sell" and "Program log: Instruction: Buy" lines
// against this exact program id. Not a guess/reconstruction from memory.
export const PUMPSWAP_PROGRAM_ID = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
// Token-2022 (Token Extensions) -- banyak token pump.fun sekarang di-mint lewat program
// ini (bukan cuma legacy TOKEN_PROGRAM_ID), jadi scan holder harus cek keduanya.
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
// Wrapped SOL -- dipakai sebagai inputMint/outputMint quote Jupiter (fase 4).
export const NATIVE_SOL_MINT = "So11111111111111111111111111111111111111112";
export const LAMPORTS_PER_SOL = 1_000_000_000;

export const DEFAULT_PARAMETERS = {
  score_threshold: 70,
  min_smart_wallets: 2,
  max_risk_pct: 1.0,
  max_concurrent_positions: 3,
  daily_stop_loss_count: 3,
  drawdown_pause_pct: 15,
} as const;
