# SolanaHunter architecture

SolanaHunter is a private, Solana-only whale-intelligence and realistic paper-execution system.

## Service boundaries

- `collector`: on-chain ingestion only. It records token activity, tracked-wallet trades, and native-SOL funding edges. It does not decide whether to trade.
- `engine`: deterministic intelligence. Legacy token filtering lives under `rules`; entity/funding signal logic lives under `intelligence`.
- `simulator`: paper execution only. Strategies select candidates, while shared fill and exit rules model quote, latency, price impact, and fees.
- `api`: read/write boundary for the private dashboard. SQL remains in `db.ts`; HTTP mapping remains in `routes`.
- `dashboard`: presentation and user controls. It never owns trading rules.
- `packages/shared`: schema-aligned contracts and Solana constants shared by services.
- `db`: append-only numbered migrations and independently repeatable parameter seeds.
- `a1-engine`: paper-only order-flow detector. It reads broad swap/market data
  from the collector database and persists opportunities, simulated positions,
  sessions, and counters to the isolated `solanahunter_shadow` database.

## Primary flow

1. A manually approved root wallet is stored in `smart_wallets`.
2. Collector subscribes to it. Native SOL transfers create `wallet_funding_edges` and automatically enroll descendants up to the configured hop limit.
3. Trades from every enrolled descendant are stored as `wallet_events`.
4. Engine converts descendant buys into auditable `whale_signals`. Funding confidence, wallet history, hop distance, and observed size determine the score.
5. Only qualified, fresh signals enter the `whale_follower` paper strategy.
6. Simulator uses the existing pessimistic Jupiter/Pump quote and virtual-ledger path. Momentum remains isolated and disabled by default.

Funding relationships are probabilistic evidence, never proof that two addresses have the same owner.

## A1 shadow flow

1. Collector subscribes to broad Pump.fun, PumpSwap, and Raydium logs and writes
   normalized swaps to `raw_swap_events` in the main database.
2. A1 reads those events plus market/SOL-USD snapshots from the main database.
3. Deterministic enrichment, scoring, chase protection, cost modelling, and risk
   gates decide whether a paper opportunity is accepted.
4. Every lifecycle record, paper position, shadow session, and bounded counter is
   written only to `solanahunter_shadow`.
5. API reads that isolated database for the `/a1/*` monitoring endpoints; the
   dashboard exposes them at `/a1`.

## Extension rules

- Add a strategy as its own candidate selector; do not mix it into another strategy's SQL.
- Keep scoring and risk calculations pure and unit tested. Workers may orchestrate I/O but may not hide business rules.
- Store every decision input and explanation with the signal or position so results can be replayed.
- Never introduce a private key into collector, engine, API, or dashboard.
