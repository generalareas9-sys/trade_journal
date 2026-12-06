-- Migration: Add subscription_activation_events table with RLS, timestamps, email lifecycle, claim handling, and realtime publication
-- Filename: 20261130163000_add_subscription_activation_events.sql

-- 1. Create the table
CREATE TABLE IF NOT EXISTS public.subscription_activation_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    subscription_id UUID NOT NULL,
    payment_reference TEXT NOT NULL,
    activation_identifier TEXT NOT NULL,
    activated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    email_status TEXT NOT NULL DEFAULT 'pending', -- pending | sending | sent | failed
    first_attempt_at TIMESTAMPTZ,
    claim_at TIMESTAMPTZ,
    dialog_seen BOOLEAN NOT NULL DEFAULT FALSE,
    dialog_seen_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Unique constraints for idempotency
-- payment_reference must be globally unique to avoid duplicate processing of the same payment.
CREATE UNIQUE INDEX IF NOT EXISTS idx_subscription_activation_events_payment_ref ON public.subscription_activation_events (payment_reference);
-- activation_identifier together with user_id is also unique to prevent duplicate activations for the same subscription.
CREATE UNIQUE INDEX IF NOT EXISTS idx_subscription_activation_events_user_sub_activation ON public.subscription_activation_events (user_id, subscription_id, activation_identifier);

-- 3. Trigger to keep updated_at current
CREATE OR REPLACE FUNCTION public.set_subscription_activation_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS set_subscription_activation_updated_at_trigger ON public.subscription_activation_events;
CREATE TRIGGER set_subscription_activation_updated_at_trigger
BEFORE UPDATE ON public.subscription_activation_events
FOR EACH ROW EXECUTE FUNCTION public.set_subscription_activation_updated_at();

-- 4. Enable Row Level Security
ALTER TABLE public.subscription_activation_events ENABLE ROW LEVEL SECURITY;

-- 5. RLS policies
-- Users can SELECT only their own rows
CREATE POLICY "allow select own activation events" ON public.subscription_activation_events
FOR SELECT USING (auth.uid() = user_id);

-- No INSERT/UPDATE policies for ordinary users – all writes must use the service role (Edge Functions)
-- Service role bypasses RLS, so we do not need explicit policies for it.

-- 6. Ensure the table is part of the realtime publication if necessary
DO $$
DECLARE
    pub_exists BOOLEAN;
    table_in_pub BOOLEAN;
BEGIN
    SELECT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') INTO pub_exists;
    IF pub_exists THEN
        -- Check if the table is already listed explicitly
        SELECT EXISTS (
            SELECT 1 FROM pg_publication_tables
            WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'subscription_activation_events'
        ) INTO table_in_pub;
        IF NOT table_in_pub THEN
            -- Check if the publication is defined as FOR ALL TABLES (no entries in pg_publication_tables)
            PERFORM 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime';
            IF NOT FOUND THEN
                -- Publication is FOR ALL TABLES – nothing to do
                RAISE NOTICE 'supabase_realtime publication is FOR ALL TABLES; table automatically included.';
            ELSE
                -- Add the table explicitly
                EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.subscription_activation_events');
                RAISE NOTICE 'Added subscription_activation_events to supabase_realtime publication.';
            END IF;
        END IF;
    END IF;
END $$;

-- 7. Indexes for efficient claim queries
CREATE INDEX IF NOT EXISTS idx_subscription_activation_events_email_status ON public.subscription_activation_events (email_status);
CREATE INDEX IF NOT EXISTS idx_subscription_activation_events_claim_at ON public.subscription_activation_events (claim_at);

-- 8. Comments for future maintainers
COMMENT ON COLUMN public.subscription_activation_events.email_status IS 'Lifecycle: pending | sending | sent | failed';
COMMENT ON COLUMN public.subscription_activation_events.first_attempt_at IS 'Timestamp of the first email attempt – used for 48‑hour idempotency window.';
COMMENT ON COLUMN public.subscription_activation_events.claim_at IS 'Timestamp of the last claim – used for lease/locking.';
