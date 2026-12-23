CREATE TABLE parameters (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION set_parameters_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_parameters_updated_at
  BEFORE UPDATE ON parameters
  FOR EACH ROW EXECUTE FUNCTION set_parameters_updated_at();

CREATE FUNCTION log_parameter_change() RETURNS trigger AS $$
BEGIN
  INSERT INTO parameter_log (param_name, old_value, new_value, changed_via)
  VALUES (
    NEW.key, OLD.value, NEW.value,
    COALESCE(current_setting('solanahunter.changed_via', true), 'manual')::parameter_changed_via
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_parameters_log
  AFTER UPDATE ON parameters
  FOR EACH ROW WHEN (OLD.value IS DISTINCT FROM NEW.value)
  EXECUTE FUNCTION log_parameter_change();
