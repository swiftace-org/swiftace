import { beforeEach, describe, expect, it, vi } from "vite-plus/test"

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  active: vi.fn(),
  manageable: vi.fn(),
  stripe: vi.fn(),
  paddle: vi.fn(),
  config: vi.fn(),
}))
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({
    middleware: () => ({
      validator: () => ({
        handler: (handler: Parameters<typeof mocks.run.mockImplementation>[0]) =>
          mocks.run.mockImplementation(handler),
      }),
    }),
  }),
}))
vi.mock("@/lib/utils", () => ({ authMiddleware: {}, integrationMiddleware: () => ({}) }))
vi.mock("@/lib/db.server", () => ({ readActiveSubscriptionByAccountId: mocks.active }))
vi.mock("@/lib/utils.server", () => ({
  getSiteUrl: () => "https://academy.example",
  getSiteConfig: mocks.config,
}))
vi.mock("../-lib/db.server", () => ({ readManageableSubscriptions: mocks.manageable }))
vi.mock("../-lib/paddle.server", () => ({ createPaddlePortal: mocks.paddle }))
vi.mock("../-lib/utils.server", () => ({
  getStripeClient: () => ({ billingPortal: { sessions: { create: mocks.stripe } } }),
}))
await import("./submit-billing-portal-session")

const context = { account: { id: 7, email: "user@example.com" } }
const stripe = { id: 1, provider: "stripe", customerId: "cus_example" }
const paddle = { id: 2, provider: "paddle", customerId: "ctm_example" }
beforeEach(() => {
  vi.clearAllMocks()
  mocks.config.mockResolvedValue({ integrations: { billing: { provider: "paddle" } } })
  mocks.active.mockResolvedValue(stripe)
  mocks.manageable.mockResolvedValue([stripe, paddle])
  mocks.stripe.mockResolvedValue({ url: "https://stripe.example" })
  mocks.paddle.mockResolvedValue({ url: "https://paddle.example" })
})
describe("billing portal ownership", () => {
  it("keeps an existing Stripe subscription manageable after enabling Paddle", async () => {
    expect(await mocks.run({ context, data: {} })).toEqual({ url: "https://stripe.example" })
    expect(mocks.stripe).toHaveBeenCalledWith({
      customer: stripe.customerId,
      return_url: "https://academy.example/settings",
    })
    expect(mocks.paddle).not.toHaveBeenCalled()
  })
  it("keeps Paddle accessible with Stripe selected", async () => {
    mocks.config.mockResolvedValue({ integrations: { billing: { provider: "stripe" } } })
    mocks.active.mockResolvedValue(paddle)
    expect(await mocks.run({ context, data: {} })).toEqual({ url: "https://paddle.example" })
    expect(mocks.paddle).toHaveBeenCalledWith(paddle, context.account.email)
    expect(mocks.stripe).not.toHaveBeenCalled()
  })
  it("only opens another subscription belonging to the signed-in account", async () => {
    expect(await mocks.run({ context, data: { recordId: 3 } })).toHaveProperty("error")
    expect(mocks.manageable).toHaveBeenCalledWith(7)
    expect(mocks.stripe).not.toHaveBeenCalled()
    expect(mocks.paddle).not.toHaveBeenCalled()
    expect(await mocks.run({ context, data: { recordId: 2 } })).toEqual({
      url: "https://paddle.example",
    })
  })
  it("rejects cross-provider plan changes", async () => {
    expect(await mocks.run({ context, data: { interval: "year" } })).toHaveProperty("error")
    expect(mocks.stripe).not.toHaveBeenCalled()
    expect(mocks.paddle).not.toHaveBeenCalled()
  })
})
