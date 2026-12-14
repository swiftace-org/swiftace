export type BillingProvider = "stripe" | "paddle"

export type AccountSubscription = {
  id: number
  accountId: number
  provider: BillingProvider
  customerId: string
  subscriptionId: string
  priceId: string | null
  /** Provider status; `ACTIVE_SUBSCRIPTION_STATUSES` says which grant access. */
  status: string
  currentPeriodEnd: Date | null
  cancelAtPeriodEnd: boolean
}

export type SubscriptionInterval = "month" | "year"

/**
 * One of the pricing page's three cards. The two paid ones have their amount read live from
 * the selected provider; the free one is a fixed zero, so all three render through the same card.
 */
export type PricingPlan = {
  name: string
  tagline: string
  benefits: string[]
  /** Already divided down from minor units, e.g. 9.9 rather than 990. */
  amount: number | null
  currency: string | null
  /** Null only for the free plan — the pro plan always has one of the two intervals. */
  interval: SubscriptionInterval | null
}

export type PaddleSubscription = {
  id: string
  customer_id: string
  status: string
  current_billing_period: { ends_at: string } | null
  scheduled_change: { action: string; effective_at: string } | null
  items: { price: { id: string } }[]
}
export type PaddlePrice = {
  status: string
  billing_cycle: { interval: string; frequency: number } | null
  unit_price: { amount: string; currency_code: string }
}
