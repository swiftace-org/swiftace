import { createServerFn } from "@tanstack/react-start"

import { authMiddleware, integrationMiddleware } from "@/lib/utils"
import {
  captureEvent,
  getSiteConfig,
  getSiteUrl,
  readHasActiveSubscription,
} from "@/lib/utils.server"
import type { SubscriptionInterval } from "@/types/subscription"

import { readLatestSubscriptionByAccountId } from "../../-lib/db.server"
import { createPaddleSession } from "../../-lib/paddle.server"
import { getStripeClient, readPriceIdForInterval } from "../../-lib/utils.server"

/** Only a verified checkout return or webhook can grant access. */
export const submitCheckoutSession = createServerFn({ method: "POST" })
  .middleware([integrationMiddleware("billing"), authMiddleware])
  .validator((data: { courseSlug?: string; interval: SubscriptionInterval }) => data)
  .handler(
    async ({
      data,
      context,
    }): Promise<
      { paddle: { transactionId: string; token: string } } | { url: string } | { error: string }
    > => {
      const { account } = context

      if (data.interval !== "month" && data.interval !== "year") {
        return { error: "Choose a monthly or yearly plan." }
      }

      if (await readHasActiveSubscription(account.id)) {
        return { error: "You already have an active subscription." }
      }

      const {
        pricing,
        integrations: { billing },
      } = await getSiteConfig()
      if (billing.provider === "paddle") {
        try {
          const paddle = await createPaddleSession(
            billing,
            account.id,
            data.interval,
            data.courseSlug,
          )
          captureEvent(account.id, "checkout_started", {
            interval: data.interval,
            courseSlug: data.courseSlug,
            provider: "paddle",
          })
          return { paddle }
        } catch {
          return { error: "Could not start Paddle checkout. Please try again." }
        }
      }
      // Trial history spans providers, but customer ids belong to just one.
      const previous = await readLatestSubscriptionByAccountId(account.id)
      const stripeCustomer =
        previous?.provider === "paddle"
          ? await readLatestSubscriptionByAccountId(account.id, "stripe")
          : previous
      const isTrial = pricing.trialEnabled && !previous
      const metadata = {
        accountId: String(account.id),
        ...(data.courseSlug ? { courseSlug: data.courseSlug } : {}),
      }

      const siteUrl = getSiteUrl()
      const cancelPath = data.courseSlug ? `/course/${data.courseSlug}` : "/pricing"

      try {
        const stripe = await getStripeClient()
        const session = await stripe.checkout.sessions.create({
          mode: "subscription",
          line_items: [{ price: await readPriceIdForInterval(data.interval), quantity: 1 }],
          ...(stripeCustomer
            ? { customer: stripeCustomer.customerId }
            : { customer_email: account.email }),
          metadata,
          // Repeated on the subscription so `customer.subscription.*` events, which don't
          // carry the session's metadata, can still be traced back to an account.
          subscription_data: {
            metadata,
            ...(isTrial
              ? {
                  trial_period_days: pricing.trialDays,
                  trial_settings: { end_behavior: { missing_payment_method: "cancel" } },
                }
              : {}),
          },
          payment_method_collection: "always",
          allowed_payment_method_types: ["card"],
          // `{CHECKOUT_SESSION_ID}` is a Stripe placeholder — it must not be encoded.
          success_url: `${siteUrl}/pricing/complete?session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${siteUrl}${cancelPath}`,
          allow_promotion_codes: true,
        })

        if (!session.url) {
          console.error(`Stripe returned checkout session ${session.id} with no URL.`)
          return { error: "Could not start the checkout. Please try again." }
        }

        captureEvent(account.id, "checkout_started", {
          interval: data.interval,
          courseSlug: data.courseSlug,
          isTrial,
        })
        return { url: session.url }
      } catch (error) {
        console.error("Failed to create a Stripe checkout session.", error)
        return { error: "Could not start the checkout. Please try again." }
      }
    },
  )
