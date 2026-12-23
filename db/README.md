# /db

Migrations SQL dan seed data PostgreSQL. Tidak ada service logic di sini.

- `migrations/` — file SQL dinomori urut (`0001_xxx.sql`, `0002_xxx.sql`, ...), dijalankan oleh
  `scripts/migrate.ts` (tracking via tabel `schema_migrations`, idempotent)
- `seed/` — seed script untuk data awal (tabel `parameters` default), dijalankan oleh `scripts/seed.ts`

Scope: **Fase 1** dari [../docs/build-plan.md](../docs/build-plan.md).

```
npm run db:up          # dari root — jalankan PostgreSQL lokal via docker compose
npm run migrate -w db
npm run seed -w db
```
