# SolanaHunter: Solana token scanner and paper-trading engine

A personal research system that watches new Solana tokens in real time, filters and scores them,
and paper-trades the candidates on live mainnet data with a deliberately pessimistic fill simulator.
It never holds private keys and never signs transactions.

<!-- Add screenshots to docs/screenshots/ and they will show here. -->

## Highlights

- Collector streams on-chain and DEX data through Helius RPC
- Deterministic rule engine for filtering, scoring and exits (AI is used only for post-trade review, never in the execution path)
- Pessimistic fill simulator: 2-5 s delay, price impact from actual liquidity, network and priority fees
- Every trading-parameter change is logged with a timestamp
- Fastify API with WebSocket push, Next.js dashboard with live charts
- Shadow-database mode for testing a new engine version side by side

## Architecture

```text
collector --> PostgreSQL <-- engine (filter + score) <-- a1-engine (pipeline, risk gate)
                 |                                   \
              api (Fastify + WebSocket)        simulator (paper fills)
                 |
           dashboard (Next.js + Recharts)
```

## Tech stack

TypeScript, Node.js, Fastify, PostgreSQL, Next.js, Recharts, Vitest, Docker Compose.

## Running locally

```bash
npm install
cp .env.example .env
npm run db:up                       # PostgreSQL in Docker
npm run migrate -w db && npm run seed -w db
npm run build --workspaces --if-present
./run-local.ps1                     # starts collector, engine, simulator, api and dashboard
```

## What is not in this repository

The scoring and signal rules (`engine/src/rules`, `engine/src/intelligence`, `a1-engine/src/rules`)
are proprietary and replaced with `PRIVATE.md` notes.

---

### About the author

Built by **Ali Mustofa**, full-stack developer focused on trading platforms, dashboards and automation.
Need something similar? [Hire me on Upwork](https://www.upwork.com/freelancers/~016d0628f29feeb2b1).
