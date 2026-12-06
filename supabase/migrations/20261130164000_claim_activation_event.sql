-- Migration: claim_activation_event function for atomic email claim
-- Filename: 20261130164000_claim_activation_event.sql

-- 1. Create the function that atomically claims a batch of activation events for email sending.
--    It updates the selected rows to status 'sending' and sets claim_at to the provided timestamp.
--    The function respects the 48‑hour idempotency window based on first_attempt_at.
--    Parameters:
--      _now                     TIMESTAMPTZ – current timestamp (used for claim_at).
--      _lease_timeout           TIMESTAMPTZ – cutoff for stale 'sending' claims.
--      _idempotency_window_hours INT      – duration of the resend window (48).
--      _batch_limit             INT      – max number of rows to claim per call (default 10).
--    Returns SETOF subscription_activation_events.

CREATE OR REPLACE FUNCTION public.claim_activation_event(
    _now TIMESTAMPTZ,
    _lease_timeout TIMESTAMPTZ,
    _idempotency_window_hours INT,
    _batch_limit INT DEFAULT 10
) RETURNS SETOF public.subscription_activation_events AS $func$
DECLARE
    rec public.subscription_activation_events%ROWTYPE;
BEGIN
    -- Select rows eligible for (re)claim, lock them, and update status atomically.
    FOR rec IN
        SELECT *
        FROM public.subscription_activation_events
        WHERE (
                email_status = 'pending'
            )
            OR (
                email_status = 'failed'
                AND first_attempt_at > _now - make_interval(hours => _idempotency_window_hours)
            )
            OR (
                email_status = 'sending'
                AND claim_at < _lease_timeout
                AND first_attempt_at > _now - make_interval(hours => _idempotency_window_hours)
            )
        ORDER BY created_at ASC
        LIMIT _batch_limit
        FOR UPDATE SKIP LOCKED
    LOOP
        UPDATE public.subscription_activation_events
        SET email_status = 'sending', claim_at = _now
        WHERE id = rec.id
        RETURNING * INTO rec;
        RETURN NEXT rec;
    END LOOP;
END;
$func$ LANGUAGE plpgsql SECURITY DEFINER;

-- Grant execute permission to the service role (used by Edge Functions)
GRANT EXECUTE ON FUNCTION public.claim_activation_event(TIMESTAMPTZ, TIMESTAMPTZ, INT, INT) TO service_role;

-- 2. Indexes to support the query conditions (already present in migration, but ensure they exist).
CREATE INDEX IF NOT EXISTS idx_subscription_activation_events_email_status ON public.subscription_activation_events (email_status);
CREATE INDEX IF NOT EXISTS idx_subscription_activation_events_claim_at ON public.subscription_activation_events (claim_at);
CREATE INDEX IF NOT EXISTS idx_subscription_activation_events_first_attempt_at ON public.subscription_activation_events (first_attempt_at);
