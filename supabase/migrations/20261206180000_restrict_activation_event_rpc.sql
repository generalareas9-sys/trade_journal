-- Restrict the SECURITY DEFINER activation-event worker RPC to trusted backend callers.
alter function public.claim_activation_event(timestamptz, timestamptz, integer, integer)
  set search_path = pg_catalog, public;

revoke all on function public.claim_activation_event(timestamptz, timestamptz, integer, integer)
  from public, anon, authenticated;

grant execute on function public.claim_activation_event(timestamptz, timestamptz, integer, integer)
  to service_role;
