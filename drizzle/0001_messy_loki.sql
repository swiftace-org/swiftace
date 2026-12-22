CREATE TABLE "paddle_checkouts" (
	"transaction_id" text PRIMARY KEY NOT NULL,
	"account_id" bigint NOT NULL,
	"price_id" text NOT NULL,
	"course_slug" text,
	"created_at" timestamp DEFAULT (now() at time zone 'utc') NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account_subscriptions" DROP CONSTRAINT "account_subscriptions_stripe_subscription_id_key";--> statement-breakpoint
ALTER TABLE "account_subscriptions" ADD COLUMN "provider" text DEFAULT 'stripe' NOT NULL;--> statement-breakpoint
ALTER TABLE "paddle_checkouts" ADD CONSTRAINT "paddle_checkouts_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_subscriptions" ADD CONSTRAINT "account_subscriptions_provider_subscription_key" UNIQUE("provider","stripe_subscription_id");