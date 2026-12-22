import { createHmac, timingSafeEqual } from "node:crypto"

import { runInTransaction } from "@/lib/schema.server"
import { getSiteConfig, requireIntegrationSetting } from "@/lib/utils.server"
import type { IntegrationSettings } from "@/types/site-config"
import type {
  AccountSubscription,
  PaddlePrice,
  PaddleSubscription,
  SubscriptionInterval,
} from "@/types/subscription"

import { reconcileSubscriptionAccess } from "./access.server"
import {
  createPaddleCheckout,
  readPaddleCheckout,
  readPaddleSubscription,
  lockSubscription,
  createOrUpdateAccountSubscription,
} from "./db.server"

async function paddle<T>(
  billing: IntegrationSettings["billing"],
  path: string,
  body?: object,
): Promise<T> {
  const key = requireIntegrationSetting(billing.paddleApiKey, "The Paddle API key")
  const host = key.startsWith("pdl_sdbx_") ? "sandbox-api.paddle.com" : "api.paddle.com"
  const response = await fetch(`https://${host}/${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      "Paddle-Version": "1",
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000),
  })
  if (!response.ok) throw new Error(`Paddle request failed (${response.status}).`)
  return ((await response.json()) as { data: T }).data
}

function paddlePriceId(billing: IntegrationSettings["billing"], interval: SubscriptionInterval) {
  return requireIntegrationSetting(
    interval === "year" ? billing.paddleAnnualPriceId : billing.paddleMonthlyPriceId,
    "The Paddle price ID",
  )
}

export async function readPaddlePrice(
  billing: IntegrationSettings["billing"],
  interval: SubscriptionInterval,
) {
  const price = await paddle<PaddlePrice>(
    billing,
    "prices/" + encodeURIComponent(paddlePriceId(billing, interval)),
  )
  if (
    price.billing_cycle?.interval !== interval ||
    price.billing_cycle.frequency !== 1 ||
    price.status !== "active"
  )
    throw new Error("Check the Paddle price and billing interval.")
  const currency = price.unit_price.currency_code
  const digits =
    new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
      .maximumFractionDigits ?? 2
  return { currency, amount: Number(price.unit_price.amount) / 10 ** digits }
}

export async function createPaddleSession(
  billing: IntegrationSettings["billing"],
  accountId: number,
  interval: SubscriptionInterval,
  courseSlug?: string,
) {
  const token = requireIntegrationSetting(billing.paddleClientToken, "The Paddle client-side token")
  const priceId = paddlePriceId(billing, interval)
  await readPaddlePrice(billing, interval)
  const { id } = await paddle<{ id: string }>(billing, "transactions", {
    items: [{ price_id: priceId, quantity: 1 }],
  })
  // Client-supplied custom data cannot establish ownership of a subscription.
  await createPaddleCheckout({ accountId, transactionId: id, priceId, courseSlug })
  return { transactionId: id, token }
}

export async function createPaddlePortal(subscription: AccountSubscription, email: string) {
  const { billing } = (await getSiteConfig()).integrations
  const path = "customers/" + encodeURIComponent(subscription.customerId)
  // The portal covers the customer's entire history. Checkout email can be edited.
  const customer = await paddle<{ email: string }>(billing, path)
  if (customer.email.toLowerCase() !== email.toLowerCase())
    return {
      error:
        "Use the Paddle link in your receipt to manage billing. Your billing email differs from your account email.",
    }
  const session = await paddle<{ urls: { general: { overview: string } } }>(
    billing,
    path + "/portal-sessions",
    { subscription_ids: [subscription.subscriptionId] },
  )
  return { url: session.urls.general.overview }
}

export async function syncPaddleTransaction(transactionId: string, expectedAccountId?: number) {
  const checkout = await readPaddleCheckout(transactionId)
  if (!checkout || (expectedAccountId !== undefined && checkout.accountId !== expectedAccountId))
    return null
  const { billing } = (await getSiteConfig()).integrations
  const transaction = await paddle<{
    status: string
    subscription_id: string | null
    items: { price: { id: string } }[]
  }>(billing, "transactions/" + encodeURIComponent(transactionId))
  if (
    !transaction.subscription_id ||
    transaction.status !== "completed" ||
    !transaction.items.some((item) => item.price.id === checkout.priceId)
  )
    return null
  const result = await syncPaddleSubscription(transaction.subscription_id, checkout)
  if (!result || result.accountId !== checkout.accountId) return null
  return { status: result.status, courseSlug: checkout.courseSlug }
}

export async function syncPaddleSubscription(
  subscriptionId: string,
  checkout?: { accountId: number; priceId: string },
) {
  const { billing } = (await getSiteConfig()).integrations
  return runInTransaction(async (tx) => {
    await lockSubscription(subscriptionId, tx)
    const existing = await readPaddleSubscription(subscriptionId, tx)
    const owner = existing ?? checkout
    if (!owner) return null
    const subscription = await paddle<PaddleSubscription>(
      billing,
      "subscriptions/" + encodeURIComponent(subscriptionId),
    )
    const priceId = subscription.items[0]?.price.id
    if (!existing && priceId !== checkout?.priceId) return null
    const cancelAtPeriodEnd = subscription.scheduled_change?.action === "cancel"
    const end = cancelAtPeriodEnd
      ? subscription.scheduled_change?.effective_at
      : subscription.current_billing_period?.ends_at
    const { accountId } = await createOrUpdateAccountSubscription(
      {
        accountId: owner.accountId,
        provider: "paddle",
        subscriptionId,
        customerId: subscription.customer_id,
        priceId: priceId ?? null,
        status: subscription.status,
        cancelAtPeriodEnd,
        currentPeriodEnd: end ? new Date(end) : null,
      },
      tx,
    )
    await reconcileSubscriptionAccess(accountId, subscription.status, tx)
    return { accountId, status: subscription.status }
  })
}

export function verifyPaddleSignature(payload: string, signature: string, secret: string) {
  if (!secret) return false
  const fields = signature.split(";").map((field) => field.trim())
  const timestamp = fields.find((field) => field.startsWith("ts="))?.slice(3)
  if (!timestamp || !/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 5)
    return false
  const digest = createHmac("sha256", secret)
    .update(timestamp + ":" + payload)
    .digest()
  return fields.some(
    (field) =>
      /^h1=[a-f0-9]{64}$/i.test(field) &&
      timingSafeEqual(digest, Buffer.from(field.slice(3), "hex")),
  )
}
