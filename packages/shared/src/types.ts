// Mirror 1:1 dari schema di /db/migrations. Jangan duplikasi tipe ini di service lain.

export type LpStatus = "locked" | "burned" | "unlocked" | "unknown";
export type TokenSource = "pumpfun" | "raydium" | "dex";
export type WalletGroup = "early_accumulator" | "momentum" | "insider" | "whale_descendant";
export type WalletEventSide = "buy" | "sell";
export type PositionMode = "paper" | "live";
export type LedgerEntryType = "deposit" | "buy" | "sell" | "fee";
export type ParameterChangedVia = "ui" | "migration" | "manual";

export interface Token {
  mint_address: string;
  symbol: string | null;
  name: string | null;
  image_uri: string | null;
  metadata_uri: string | null;
  metadata_checked_at: string | null;
  created_at: string | null;
  deployer_address: string | null;
  mint_authority_revoked: boolean;
  freeze_authority_revoked: boolean;
  lp_status: LpStatus;
  first_seen_at: string;
  source: TokenSource;
}

export interface TokenSnapshot {
  id: number;
  token_mint: string;
  ts: string;
  price_usd: number | null;
  liquidity_usd: number | null;
  market_cap: number | null;
  holder_count: number | null;
  top10_holder_pct: number | null;
  volume_1h: number | null;
}

export interface SmartWallet {
  address: string;
  label: string | null;
  wallet_group: WalletGroup;
  first_seen: string;
  last_evaluated: string | null;
  rolling_pnl_30d: number | null;
  win_rate_30d: number | null;
  is_active: boolean;
}

export interface WalletEvent {
  id: number;
  wallet_address: string;
  token_mint: string;
  side: WalletEventSide;
  amount_sol: number;
  amount_token: number;
  tx_signature: string;
  block_time: string;
}

export interface FilterResult {
  id: number;
  token_mint: string;
  ts: string;
  passed_hard_filter: boolean;
  reject_reason: string | null;
  score: number | null;
  score_breakdown: Record<string, unknown> | null;
}

export interface Position {
  id: number;
  token_mint: string;
  mode: PositionMode;
  opened_at: string;
  closed_at: string | null;
  entry_price: number;
  entry_token_amount_raw: string | null;
  exit_price: number | null;
  size_sol: number;
  simulated_slippage_pct: number | null;
  trigger_signal: Record<string, unknown> | null;
  score_at_entry: number | null;
  pnl_sol: number | null;
  pnl_pct: number | null;
  close_reason: string | null;
}

export interface VirtualLedgerEntry {
  id: number;
  ts: string;
  type: LedgerEntryType;
  amount_sol: number;
  balance_after: number;
  position_id: number | null;
}

export interface ParameterLogEntry {
  id: number;
  ts: string;
  param_name: string;
  old_value: unknown;
  new_value: unknown;
  changed_via: ParameterChangedVia;
}

export interface Parameter {
  key: string;
  value: unknown;
  updated_at: string;
}

export interface AiEvaluation {
  id: number;
  position_id: number;
  ts: string;
  verdict: string;
  reasoning: string;
  proposed_changes: Record<string, unknown> | null;
  approved: boolean | null;
}

export interface WalletEntity {
  id: number;
  root_address: string;
  label: string | null;
  confidence: number;
  status: "watching" | "qualified" | "paused";
  created_at: string;
  updated_at: string;
}

export interface WalletFundingEdge {
  id: number;
  entity_id: number;
  source_address: string;
  target_address: string;
  amount_sol: number;
  tx_signature: string;
  block_time: string;
  hop_depth: number;
  confidence: number;
}

export interface WhaleSignal {
  id: number;
  entity_id: number;
  wallet_event_id: number;
  wallet_address: string;
  token_mint: string;
  observed_at: string;
  funding_confidence: number;
  wallet_quality_score: number;
  signal_score: number;
  status: "detected" | "qualified" | "rejected" | "paper_opened" | "expired";
  reasons: string[];
  created_at: string;
}
