// Mock DB client Stage 3, dipakai HANYA di test (persist.ts/lifecycle.ts
// menerima `Queryable` generik lewat dependency injection -- lihat catatan
// batasan di persist.ts & FINAL REPORT bagian K: ini BUKAN pengujian terhadap
// Postgres asli, ini pengujian terhadap kontrak SQL yang kita tulis sendiri,
// diimplementasikan ulang secara sederhana di memori supaya perilaku
// ON CONFLICT / WHERE status='open' bisa diverifikasi deterministik tanpa DB.

import type { QueryResult, Queryable } from "./persist.js";

export interface MockOpportunityRow {
  id: number;
  signature: string | null;
  status: string;
  mint_address: string;
  observed_at: Date;
  [key: string]: unknown;
}

export interface MockPositionRow {
  id: number;
  opportunity_id: number;
  mint_address: string;
  status: string;
  entry_price: number;
  opened_at: Date;
  a1_score: number;
  predicted_impact_pct: number | null;
  [key: string]: unknown;
}

export class MockDb implements Queryable {
  opportunities: MockOpportunityRow[] = [];
  positions: MockPositionRow[] = [];
  walletEvents: { id: number; token_mint: string; side: "buy" | "sell"; amount_sol: number; block_time: Date }[] = [];
  private nextOppId = 1;
  private nextPosId = 1;

  async query<T = unknown>(text: string, params: unknown[] = []): Promise<QueryResult<T>> {
    const sql = text.replace(/\s+/g, " ").trim();

    if (sql.startsWith("INSERT INTO a1_opportunities")) {
      const signature = params[15] as string;
      if (signature && this.opportunities.some((o) => o.signature === signature)) {
        return { rows: [], rowCount: 0 };
      }
      const id = this.nextOppId++;
      const row: MockOpportunityRow = {
        id,
        mint_address: params[0] as string,
        observed_at: new Date(params[1] as number),
        trade_usd: params[2],
        pool_liquidity_usd: params[3],
        trade_to_liquidity_ratio: params[4],
        estimated_impact_pct: params[5],
        buy_pressure: params[6],
        already_moved_pct: params[7],
        remaining_impact_pct: params[8],
        pipeline_latency_ms: params[9],
        a1_score: params[10],
        expected_net_edge_pct: params[11],
        passed: params[12],
        rejection_reasons: params[13],
        decision_snapshot: params[14],
        signature,
        status: params[16] as string,
        side: params[17],
        base_amount: params[18],
        quote_amount: params[19],
        price_usd: params[20],
        price_kind: params[21],
        dex: params[22],
        pool_address: params[23],
        confidence: params[24],
        enrichment_source: params[25],
        market_state_age_ms: params[26],
        enrichment_reasons: params[27],
        slot: params[28],
        collector_received_at: params[30],
        normalized_at: params[31],
        normalization_latency_ms: params[36],
        enrichment_latency_ms: params[37],
        persistence_latency_ms: null,
        total_latency_ms: null,
        shadow_session_id: (params[40] as string | null) ?? null,
      };
      this.opportunities.push(row);
      return { rows: [{ id } as unknown as T], rowCount: 1 };
    }

    if (sql.startsWith("UPDATE a1_opportunities SET persistence_latency_ms")) {
      const [id, persistenceLatencyMs, totalLatencyMs] = params as [number, number, number | null];
      const row = this.opportunities.find((o) => o.id === id);
      if (row) {
        row.persistence_latency_ms = persistenceLatencyMs;
        row.total_latency_ms = totalLatencyMs;
      }
      return { rows: [], rowCount: row ? 1 : 0 };
    }

    if (sql.startsWith("SELECT observed_at FROM a1_opportunities")) {
      const [mint] = params as [string];
      const match = this.opportunities
        .filter((o) => o.mint_address === mint && (o.status === "ACCEPTED" || o.status === "REJECTED"))
        .sort((a, b) => b.observed_at.getTime() - a.observed_at.getTime())[0];
      return { rows: match ? [{ observed_at: match.observed_at } as unknown as T] : [], rowCount: match ? 1 : 0 };
    }

    if (sql.startsWith("INSERT INTO a1_positions")) {
      const [opportunityId, mintAddress, entryPrice, a1Score, buyPressureAtEntry, pipelineLatencyMs, predictedImpactPct] =
        params as [number, string, number, number, number, number, number | null];
      if (this.positions.some((p) => p.opportunity_id === opportunityId)) {
        return { rows: [], rowCount: 0 };
      }
      const id = this.nextPosId++;
      const row: MockPositionRow = {
        id,
        opportunity_id: opportunityId,
        mint_address: mintAddress,
        status: "open",
        entry_price: entryPrice,
        opened_at: new Date(),
        a1_score: a1Score,
        buy_pressure_at_entry: buyPressureAtEntry,
        pipeline_latency_ms: pipelineLatencyMs,
        predicted_impact_pct: predictedImpactPct,
      };
      this.positions.push(row);
      return { rows: [{ id } as unknown as T], rowCount: 1 };
    }

    if (sql.startsWith("SELECT id, opportunity_id, mint_address, entry_price, opened_at")) {
      const open = this.positions.filter((p) => p.status === "open");
      return { rows: open as unknown as T[], rowCount: open.length };
    }

    if (sql.startsWith("UPDATE a1_positions SET")) {
      const [id, exitPrice, grossPnlPct, feesPct, simulatedSlippagePct, netPnlPct, holdMs, realizedMovePct, exitReason] =
        params as [number, number, number, number, number, number, number, number, string];
      const row = this.positions.find((p) => p.id === id && p.status === "open");
      if (!row) return { rows: [], rowCount: 0 };
      row.status = "closed";
      row.exit_price = exitPrice;
      row.gross_pnl_pct = grossPnlPct;
      row.fees_pct = feesPct;
      row.simulated_slippage_pct = simulatedSlippagePct;
      row.net_pnl_pct = netPnlPct;
      row.hold_ms = holdMs;
      row.realized_move_pct = realizedMovePct;
      row.exit_reason = exitReason;
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith("SELECT side, amount_sol, block_time FROM wallet_events")) {
      const [mint, sinceMs] = params as [string, number];
      const rows = this.walletEvents.filter((e) => e.token_mint === mint && e.block_time.getTime() >= sinceMs);
      return { rows: rows as unknown as T[], rowCount: rows.length };
    }

    if (sql.startsWith("SELECT key, value FROM parameters")) {
      return { rows: [], rowCount: 0 };
    }

    throw new Error(`MockDb: unhandled query: ${sql}`);
  }
}
