import { createServerFn } from "@tanstack/react-start"

import { readActiveSubscriptionByAccountId } from "@/lib/db.server"
import { authMiddleware } from "@/lib/utils"
import { getSiteConfig } from "@/lib/utils.server"
import type { BillingProvider, SubscriptionInterval } from "@/types/subscription"

import { readManageableSubscriptions } from "../../-lib/db.server"
import { readIntervalForPriceId, readSubscriptionPlans } from "../../-lib/utils.server"

/** Only return local row ids to select between overlapping subscriptions. */
export const loadSubscriptionSettings = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(
    async ({
      context,
    }): Promise<{
      provider: BillingProvider | null
      otherSubscriptions: { id: number; provider: BillingProvider; status: string }[]
      canSwitch: boolean
      isSubscribed: boolean
      isTrialing: boolean
      interval: SubscriptionInterval | null
      amount: number | null
      currency: string | null
      currentPeriodEnd: Date | null
      cancelAtPeriodEnd: boolean
    }> => {
      const [subscription, subscriptions] = await Promise.all([
        readActiveSubscriptionByAccountId(context.account.id),
        readManageableSubscriptions(context.account.id),
      ])
      const interval = await readIntervalForPriceId(subscription?.priceId ?? null)
      const plan = interval ? (await readSubscriptionPlans(subscription?.provider))[interval] : null

      return {
        provider: subscription?.provider ?? null,
        otherSubscriptions: subscriptions
          .filter((row) => row.id !== subscription?.id)
          .map(({ id, provider, status }) => ({ id, provider, status })),
        canSwitch:
          subscription?.provider === "stripe" &&
          (await getSiteConfig()).integrations.billing.provider === "stripe",
        isSubscribed: !!subscription,
        isTrialing: subscription?.status === "trialing",
        interval,
        amount: plan?.amount ?? null,
        currency: plan?.currency ?? null,
        currentPeriodEnd: subscription?.currentPeriodEnd ?? null,
        cancelAtPeriodEnd: subscription?.cancelAtPeriodEnd ?? false,
      }
    },
  )
