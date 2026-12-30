ALTER TABLE "back_in_stock_subscriptions" ADD COLUMN "next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL;
