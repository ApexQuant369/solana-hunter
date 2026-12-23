CREATE TABLE ai_evaluations (
  id bigserial PRIMARY KEY,
  position_id bigint NOT NULL REFERENCES positions(id),
  ts timestamptz NOT NULL DEFAULT now(),
  verdict text NOT NULL,
  reasoning text NOT NULL,
  proposed_changes jsonb,
  approved boolean
);

CREATE INDEX idx_ai_evaluations_position ON ai_evaluations (position_id);
