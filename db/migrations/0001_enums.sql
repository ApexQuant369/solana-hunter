CREATE TYPE lp_status AS ENUM ('locked', 'burned', 'unlocked', 'unknown');
CREATE TYPE token_source AS ENUM ('pumpfun', 'raydium');
CREATE TYPE wallet_group AS ENUM ('early_accumulator', 'momentum', 'insider');
CREATE TYPE wallet_event_side AS ENUM ('buy', 'sell');
CREATE TYPE position_mode AS ENUM ('paper', 'live');
CREATE TYPE ledger_entry_type AS ENUM ('deposit', 'buy', 'sell', 'fee');
CREATE TYPE parameter_changed_via AS ENUM ('ui', 'migration', 'manual');
