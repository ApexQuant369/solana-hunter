-- Stage 5B: mark whether raw_swap_events.input_amount/output_amount's SOL
-- side was isolated defensibly (WSOL token-account balance delta) rather than
-- derived from a raw native-SOL lamport delta (which can include tx
-- fee/priority fee/rent/other-instruction effects -- see FINAL REPORT bagian
-- F). Default false preserves existing rows' (and existing DEXes') known,
-- pre-existing semantics unchanged; only the new PumpSwap parser
-- (collector/src/helius/rpc.ts getPumpSwapTxDetails) ever writes true.
-- Additive only.
ALTER TABLE raw_swap_events ADD COLUMN IF NOT EXISTS quote_amount_isolated BOOLEAN NOT NULL DEFAULT false;
