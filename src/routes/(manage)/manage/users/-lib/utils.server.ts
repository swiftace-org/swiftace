import type { IntegrationSettings } from "@/types/site-config"
import type { ManagedUserSubscription, SubscriptionPlan } from "@/types/user"

/** The price ids are server-only config, so the plan is resolved before it reaches the table. */
export function toSubscriptionPlan(
  priceIds: (string | null)[],
  {
    monthlyPriceId,
    annualPriceId,
    paddleMonthlyPriceId,
    paddleAnnualPriceId,
  }: IntegrationSettings["billing"],
): SubscriptionPlan {
  if (!priceIds.length) return "free"
  if ([annualPriceId, paddleAnnualPriceId].some((id) => id && priceIds.includes(id)))
    return "yearly"
  if ([monthlyPriceId, paddleMonthlyPriceId].some((id) => id && priceIds.includes(id)))
    return "monthly"
  return "pro"
}

/**
 * Cancelling leaves the old subscription live until its period ends, and they can resubscribe
 * meanwhile, so it's only "canceling" when every live one is — and the link goes to one that renews.
 */
export function toSubscriptionSummary(
  subscriptions: {
    provider: ManagedUserSubscription["provider"]
    subscriptionId: string
    status: string
    cancelAtPeriodEnd: boolean
  }[],
  paymentFailed: boolean,
): ManagedUserSubscription | null {
  if (!subscriptions.length) return null
  const renewing = subscriptions.find((subscription) => !subscription.cancelAtPeriodEnd)
  return {
    provider: (renewing ?? subscriptions[0]).provider,
    subscriptionId: (renewing ?? subscriptions[0]).subscriptionId,
    trialing: subscriptions.some((subscription) => subscription.status === "trialing"),
    canceling: !renewing,
    paymentFailed,
  }
}
