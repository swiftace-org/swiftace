import { createServerFn } from "@tanstack/react-start"
import type Stripe from "stripe"

import { readActiveSubscriptionByAccountId } from "@/lib/db.server"
import { authMiddleware, integrationMiddleware } from "@/lib/utils"
import { getSiteUrl, getSiteConfig } from "@/lib/utils.server"
import type { SubscriptionInterval } from "@/types/subscription"

import { readManageableSubscriptions } from "../-lib/db.server"
import { createPaddlePortal } from "../-lib/paddle.server"
import { getStripeClient, readPriceIdForInterval } from "../-lib/utils.server"

/** Plan changes use Stripe’s confirmation flow. Management always follows the original provider. */
export const submitBillingPortalSession = createServerFn({ method: "POST" })
  .middleware([integrationMiddleware("billing"), authMiddleware])
  .validator((data: { interval?: SubscriptionInterval; recordId?: number }) => data)
  .handler(async ({ data, context }): Promise<{ url: string } | { error: string }> => {
    const subscription =
      data.recordId === undefined
        ? await readActiveSubscriptionByAccountId(context.account.id)
        : (await readManageableSubscriptions(context.account.id)).find(
            (row) => row.id === data.recordId,
          )

    if (!subscription) {
      return { error: "You don't have a subscription to manage yet." }
    }

    if (
      data.interval &&
      (data.recordId !== undefined ||
        subscription.provider !== "stripe" ||
        (await getSiteConfig()).integrations.billing.provider !== "stripe" ||
        subscription.cancelAtPeriodEnd)
    )
      return { error: "Please manage your existing subscription in settings." }
    if (subscription.provider === "paddle") {
      try {
        return await createPaddlePortal(subscription, context.account.email)
      } catch {
        return { error: "Could not open Paddle. Try again or use the link in your receipt." }
      }
    }
    if (data.interval && subscription.priceId === (await readPriceIdForInterval(data.interval))) {
      return { error: "You're already on that plan." }
    }

    try {
      const flowData = data.interval
        ? await buildPlanChangeFlow(subscription.subscriptionId, data.interval)
        : undefined

      const stripe = await getStripeClient()
      const session = await stripe.billingPortal.sessions.create({
        customer: subscription.customerId,
        return_url: `${getSiteUrl()}/settings`,
        ...(flowData ? { flow_data: flowData } : {}),
      })

      return { url: session.url }
    } catch (error) {
      console.error(`Failed to open a billing portal for account ${context.account.id}.`, error)
      // Overwhelmingly this means the portal — or its plan-switching feature — has never been
      // turned on in the Stripe dashboard, a one-time setup step rather than anything they did.
      return { error: "Could not open the billing portal. Please try again." }
    }
  })

/**
 * The deep link to Stripe's "confirm your plan change" screen. It needs the id of the item
 * being repriced, which we don't store, so the subscription is re-read from Stripe.
 */
async function buildPlanChangeFlow(
  subscriptionId: string,
  interval: SubscriptionInterval,
): Promise<Stripe.BillingPortal.SessionCreateParams.FlowData> {
  const subscription = await (await getStripeClient()).subscriptions.retrieve(subscriptionId)

  const item = subscription.items.data[0]
  if (!item) throw new Error(`Stripe subscription ${subscriptionId} has no items.`)

  return {
    type: "subscription_update_confirm",
    subscription_update_confirm: {
      subscription: subscriptionId,
      items: [{ id: item.id, price: await readPriceIdForInterval(interval), quantity: 1 }],
    },
  }
}
