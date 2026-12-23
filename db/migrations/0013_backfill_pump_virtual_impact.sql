UPDATE positions
SET trigger_signal = jsonb_set(
  jsonb_set(
    trigger_signal,
    '{virtual_token_reserve_delta}',
    to_jsonb(entry_token_amount_raw),
    true
  ),
  '{virtual_quote_reserve_delta}',
  to_jsonb((
    CEIL(
      ((trigger_signal->>'entry_curve_token_reserves')::numeric
        * (trigger_signal->>'entry_curve_quote_reserves')::numeric)
      / ((trigger_signal->>'entry_curve_token_reserves')::numeric - entry_token_amount_raw::numeric)
    ) - (trigger_signal->>'entry_curve_quote_reserves')::numeric
  )::text),
  true
)
WHERE trigger_signal->>'strategy' = 'pumpfun_early_buyer'
  AND entry_token_amount_raw IS NOT NULL
  AND NOT trigger_signal ? 'virtual_quote_reserve_delta';
