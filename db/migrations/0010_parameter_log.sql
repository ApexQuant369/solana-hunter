CREATE TABLE parameter_log (
  id bigserial PRIMARY KEY,
  ts timestamptz NOT NULL DEFAULT now(),
  param_name text NOT NULL,
  old_value jsonb,
  new_value jsonb,
  changed_via parameter_changed_via NOT NULL
);

CREATE INDEX idx_parameter_log_name_ts ON parameter_log (param_name, ts);
