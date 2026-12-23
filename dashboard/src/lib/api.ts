import type { FilterResult, Parameter, ParameterLogEntry, Position } from "@solanahunter/shared";
import type { WalletEntity, WhaleSignal } from "@solanahunter/shared";
import { API_TOKEN, API_URL } from "./config";

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${API_TOKEN}`,
      "Content-Type": "application/json",
      ...init?.headers,
    },
    cache: "no-store",
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`${init?.method ?? "GET"} ${path} gagal (${res.status}): ${body}`);
  }

  return res.json() as Promise<T>;
}

export interface EquityPoint {
  ts: string;
  balance: number;
}

export interface OverviewStats {
  trade_count: number;
  win_rate_pct: number;
  expectancy_sol: number | null;
  expectancy_pct: number | null;
  profit_factor: number | null;
  max_drawdown_pct: number;
  avg_hold_time_hours: number | null;
  equity_curve: EquityPoint[];
}

export interface DailyPnl {
  trade_date: string;
  realized_pnl_sol: number;
  gross_pnl_sol: number;
  total_fee_sol: number;
  trade_count: number;
  win_count: number;
  loss_count: number;
  updated_at: string;
}

export interface SignalBucketStats {
  signal: string;
  trade_count: number;
  win_rate_pct: number;
  expectancy_sol: number | null;
  expectancy_pct: number | null;
  profit_factor: number | null;
  avg_hold_time_hours: number | null;
}

export interface LiveCandidate extends FilterResult {
  symbol: string | null;
  name: string | null;
  image_uri: string | null;
  source: string;
  first_seen_at: string;
  liquidity_usd: number | null;
  smart_wallet_count: number;
}
export interface WhaleSignalView extends WhaleSignal { entity_label: string | null; entity_root_address: string; symbol: string | null; name: string | null; image_uri: string | null; amount_sol: number; hop_depth: number; }
export interface WalletEntityView extends WalletEntity { member_count: number; funding_edge_count: number; latest_activity: string | null; }
export interface WalletEntityDetail {
  entity: WalletEntityView & { source: string; gmgn_trade_count: number; gmgn_last_seen: string | null };
  members: Array<{ address: string; role: string; hop_depth: number; confidence: number; discovered_at: string }>;
  funding_edges: Array<{ source_address: string; target_address: string; amount_sol: number; tx_signature: string; block_time: string; hop_depth: number }>;
  recent_trades: Array<{ transaction_hash: string; token_mint: string; symbol: string | null; image_uri: string | null; side: string; amount_usd: number | null; price_usd: number | null; traded_at: string }>;
  recent_onchain_events: Array<{ tx_signature: string; wallet_address: string; token_mint: string; symbol: string | null; image_uri: string | null; side: string; amount_sol: number; block_time: string }>;
}
export interface DiscoveryCandidateView { wallet_address: string; distinct_tokens: number; winning_tokens: number; win_rate: number; average_return_pct: number; discovery_score: number; status: string; last_seen: string; }
export interface DiscoveryTokenView { token_mint: string; symbol: string | null; name: string | null; image_uri: string | null; observed_at: string; entry_price_usd: number | null; current_price_usd: number | null; highest_price_usd: number | null; return_pct: number | null; }
export interface A1Overview {
  mode: "shadow" | "paper"; opportunities_total: number; accepted_total: number; rejected_total: number;
  incomplete_total: number; open_positions: number; closed_positions: number; latest_event_at: string | null;
  latest_session: null | { shadow_session_id: string; started_at: string; ended_at: string | null; status: string };
  counters: Record<string, number> | null;
}
export interface A1Opportunity {
  id: number; signature: string; mint_address: string; status: string; side: string | null; trade_usd: number | null;
  pool_liquidity_usd: number | null; trade_to_liquidity_ratio: number | null; estimated_impact_pct: number | null;
  buy_pressure: number | null; remaining_impact_pct: number | null; a1_score: number | null;
  expected_net_edge_pct: number | null; rejection_reasons: string[]; dex: string | null; confidence: string | null;
  total_latency_ms: number | null; detected_at: string;
}
export interface A1Position { id: number; mint_address: string; status: string; opened_at: string; closed_at: string | null; entry_price: number; exit_price: number | null; net_pnl_pct: number | null; a1_score: number; exit_reason: string | null; }
export interface A1Session { shadow_session_id: string; started_at: string; ended_at: string | null; status: string; provider_events_received: number; normalized_swaps: number; a1_accepted: number; a1_rejected: number; paper_entries: number; paper_exits: number; }

export interface OpenPosition extends Position {
  current_value_sol?: number | null;
  unrealized_pnl_sol?: number | null;
  unrealized_pnl_pct?: number | null;
  entry_fee_sol: number;
  exit_fee_sol: number;
  total_fee_sol: number;
  gross_pnl_sol: number;
  position_status?: "tertahan";
  hold_reason?: "menunggu_buyer_dan_profit" | "menunggu_target_profit" | "menunggu_eksekusi_tp" | "route_jual_tidak_tersedia" | "strategi_warisan";
}

export interface PositionsPage<T = Position> {
  data: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface JournalDetail {
  position: OpenPosition;
  token: { mint_address: string; symbol: string | null; name: string | null; source: string } | null;
  entry_snapshot: Record<string, unknown> | null;
  current_snapshot: Record<string, unknown> | null;
}

export const api = {
  a1Overview: () => apiFetch<A1Overview>("/a1/overview"),
  a1Opportunities: (limit = 100) => apiFetch<A1Opportunity[]>(`/a1/opportunities?limit=${limit}`),
  a1Positions: (limit = 100) => apiFetch<A1Position[]>(`/a1/positions?limit=${limit}`),
  a1Sessions: (limit = 25) => apiFetch<A1Session[]>(`/a1/sessions?limit=${limit}`),
  whaleSignals: (status?: string) => apiFetch<WhaleSignalView[]>(`/intelligence/signals${status ? `?status=${status}` : ""}`),
  walletEntities: () => apiFetch<WalletEntityView[]>("/intelligence/entities"),
  walletEntityDetail: (id: number) => apiFetch<WalletEntityDetail>(`/intelligence/entities/${id}`),
  discoveryCandidates: () => apiFetch<DiscoveryCandidateView[]>("/intelligence/discovery"),
  discoveryTokens: (wallet: string) => apiFetch<DiscoveryTokenView[]>(`/intelligence/discovery/${wallet}/tokens`),
  createWalletEntity: (address: string, label?: string) => apiFetch<WalletEntity>("/intelligence/entities", {
    method: "POST", body: JSON.stringify({ address, label }),
  }),
  balance: () => apiFetch<{ balance_sol: number }>("/balance"),
  statsOverview: () => apiFetch<OverviewStats>("/stats/overview"),
  statsBySignal: () => apiFetch<SignalBucketStats[]>("/stats/by-signal"),
  statsDaily: () => apiFetch<DailyPnl[]>("/stats/daily"),
  candidatesLive: () => apiFetch<LiveCandidate[]>("/candidates/live"),
  positions: (status: "open" | "closed", opts?: { limit?: number; offset?: number }) =>
    apiFetch<PositionsPage<OpenPosition>>(
      `/positions?status=${status}&limit=${opts?.limit ?? 20}&offset=${opts?.offset ?? 0}`,
    ),
  journal: (id: number) => apiFetch<JournalDetail>(`/journal/${id}`),
  parameters: () => apiFetch<Parameter[]>("/parameters"),
  parameterLog: (limit = 50) => apiFetch<ParameterLogEntry[]>(`/parameters/log?limit=${limit}`),
  patchParameter: (key: string, value: unknown) =>
    apiFetch<Parameter>(`/parameters/${key}`, { method: "PATCH", body: JSON.stringify({ value }) }),
  killswitch: (enabled: boolean) =>
    apiFetch<Parameter>("/killswitch", { method: "POST", body: JSON.stringify({ enabled }) }),
};
