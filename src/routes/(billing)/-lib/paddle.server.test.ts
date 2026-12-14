import { createHmac, randomUUID } from "node:crypto"

import { eq } from "drizzle-orm"
import { afterAll, afterEach, expect, it, vi } from "vite-plus/test"

import { DEFAULT_INTEGRATION_SETTINGS } from "@/lib/config"

import {
  createPaddleSession,
  createPaddlePortal,
  syncPaddleTransaction,
  syncPaddleSubscription,
  verifyPaddleSignature,
  readPaddlePrice,
} from "./paddle.server"

vi.mock("@/lib/config.server", () => ({ DATABASE_URL: process.env.TEST_DATABASE_URL }))
vi.mock("@/lib/utils.server", () => ({
  getSiteConfig: async () => ({ integrations: { billing } }),
  requireIntegrationSetting: (value: string) => value,
}))
const billing = {
  ...DEFAULT_INTEGRATION_SETTINGS.billing,
  paddleApiKey: "pdl_sdbx_apikey_example",
  paddleClientToken: "test_example",
  paddleMonthlyPriceId: "pri_month",
  paddleAnnualPriceId: "pri_year",
}
const subscription = {
  id: 1,
  accountId: 2,
  provider: "paddle" as const,
  subscriptionId: "sub_" + randomUUID(),
  priceId: "pri_month",
  customerId: "ctm_example",
  status: "active",
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
}
const transactionId = "txn_" + randomUUID()
const response = (data: unknown) => Response.json({ data })
const price = {
  status: "active",
  billing_cycle: { interval: "month", frequency: 1 },
  unit_price: { amount: "1200", currency_code: "USD" },
}
afterEach(() => vi.unstubAllGlobals())
afterAll(async () => {
  await (globalThis as unknown as { __appDbPool?: { end(): Promise<void> } }).__appDbPool?.end()
})

it("authenticates raw Paddle payloads and rejects stale, tampered and malformed signatures", () => {
  const body = '{"event_type":"transaction.completed"}'
  const secret = "test"
  function sign(ts: number) {
    return (
      "ts=" +
      ts +
      ";h1=" +
      createHmac("sha256", secret)
        .update(ts + ":" + body)
        .digest("hex")
    )
  }
  const now = Math.floor(Date.now() / 1000)
  expect(verifyPaddleSignature(body, sign(now), secret)).toBe(true)
  expect(verifyPaddleSignature(body + " ", sign(now), secret)).toBe(false)
  expect(verifyPaddleSignature(body, sign(now - 10), secret)).toBe(false)
  expect(verifyPaddleSignature(body, "ts=" + now + ";h1=abcd", secret)).toBe(false)
  expect(verifyPaddleSignature(body, sign(now), "")).toBe(false)
})
it("reads the correct currency units and rejects the wrong interval", async () => {
  const request = vi.fn(async () =>
    response({ ...price, unit_price: { amount: "1200", currency_code: "JPY" } }),
  )
  vi.stubGlobal("fetch", request)
  expect(await readPaddlePrice(billing, "month")).toEqual({ amount: 1200, currency: "JPY" })
  expect(request).toHaveBeenCalledWith(
    "https://sandbox-api.paddle.com/prices/pri_month",
    expect.anything(),
  )
  await expect(readPaddlePrice(billing, "year")).rejects.toThrow()
})
it("creates a fresh Paddle portal after switching to Stripe only for a matching email", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(response({ email: "other@example.com" }))
    .mockResolvedValueOnce(response({ email: "user@example.com" }))
    .mockResolvedValueOnce(response({ urls: { general: { overview: "https://portal.example" } } }))
  vi.stubGlobal("fetch", request)
  expect(await createPaddlePortal(subscription, "user@example.com")).toHaveProperty("error")
  expect(request).toHaveBeenCalledTimes(1)
  expect(await createPaddlePortal(subscription, "user@example.com")).toEqual({
    url: "https://portal.example",
  })
  expect(request).toHaveBeenLastCalledWith(
    "https://sandbox-api.paddle.com/customers/ctm_example/portal-sessions",
    expect.objectContaining({
      body: JSON.stringify({ subscription_ids: [subscription.subscriptionId] }),
    }),
  )
})
it.skipIf(!process.env.TEST_DATABASE_URL)(
  "binds checkout to the account, reconciles repeats and preserves Stripe access after Paddle cancellation",
  async () => {
    const { db, accounts, accountSubscriptions, courseEnrollments, courses } =
      await import("@/lib/schema.server")
    const { readActiveSubscriptionByAccountId } = await import("@/lib/db.server")
    const username = randomUUID()
    const [account] = await db
      .insert(accounts)
      .values({ name: "Test", email: username + "@example.com", username })
      .returning()
    const accountId = account!.id
    const [course] = await db
      .insert(courses)
      .values({ title: "Paid", slug: username, ownerId: accountId })
      .returning()
    await db.insert(courseEnrollments).values({
      courseId: course!.id,
      enrolleeId: accountId,
      paymentStatus: "SUBSCRIPTION_GRANTED",
    })
    const sub = {
      status: "trialing",
      customer_id: subscription.customerId,
      items: [{ price: { id: "pri_month" } }],
      current_billing_period: { ends_at: "2030-01-01T00:00:00Z" },
      scheduled_change: { action: "cancel", effective_at: "2030-01-01T00:00:00Z" },
    }
    const txn = {
      status: "completed",
      subscription_id: subscription.subscriptionId,
      items: sub.items,
    }
    const request = vi.fn(async (url: string) =>
      response(
        url.includes("/prices/")
          ? price
          : url.endsWith("/transactions")
            ? { id: transactionId }
            : url.includes("/transactions/")
              ? txn
              : sub,
      ),
    )
    vi.stubGlobal("fetch", request)
    await createPaddleSession(billing, accountId, "month", username)
    expect(await syncPaddleTransaction(transactionId, accountId + 1)).toBeNull()
    expect(await syncPaddleSubscription("sub_unknown")).toBeNull()
    expect(request).toHaveBeenCalledTimes(2)
    txn.status = "ready"
    expect(await syncPaddleTransaction(transactionId)).toBeNull()
    txn.status = "completed"
    await Promise.all([
      syncPaddleTransaction(transactionId, accountId),
      syncPaddleTransaction(transactionId),
    ])
    expect(await readActiveSubscriptionByAccountId(accountId)).toMatchObject({
      provider: "paddle",
      status: "trialing",
      cancelAtPeriodEnd: true,
    })
    await db.insert(accountSubscriptions).values({
      accountId,
      customerId: "cus_test",
      subscriptionId: subscription.subscriptionId,
      status: "active",
    })
    sub.status = "canceled"
    await syncPaddleSubscription(subscription.subscriptionId)
    expect(await readActiveSubscriptionByAccountId(accountId)).toMatchObject({ provider: "stripe" })
    const rows = await db
      .select()
      .from(courseEnrollments)
      .where(eq(courseEnrollments.enrolleeId, accountId))
    expect(rows[0]?.deleted).toBe(false)
  },
)
