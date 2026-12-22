import { createFileRoute } from "@tanstack/react-router"

import { getSiteConfig } from "@/lib/utils.server"

import {
  syncPaddleSubscription,
  syncPaddleTransaction,
  verifyPaddleSignature,
} from "../../-lib/paddle.server"

export const Route = createFileRoute("/(billing)/api/paddle/webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { billing } = (await getSiteConfig()).integrations
        if (!billing.enabled) return new Response("Billing is turned off", { status: 503 })
        const payload = await request.text()
        if (
          !verifyPaddleSignature(
            payload,
            request.headers.get("paddle-signature") ?? "",
            billing.paddleWebhookSecret,
          )
        )
          return new Response("Invalid signature", { status: 400 })
        try {
          const event = JSON.parse(payload) as {
            event_type: string
            data: { id: string; transaction_id?: string }
          }
          if (event.event_type === "transaction.completed")
            await syncPaddleTransaction(event.data.id)
          else if (event.event_type === "subscription.created" && event.data.transaction_id)
            await syncPaddleTransaction(event.data.transaction_id)
          else if (event.event_type.startsWith("subscription."))
            await syncPaddleSubscription(event.data.id)
          return new Response(null, { status: 204 })
        } catch {
          return new Response("Failed to sync Paddle subscription", { status: 500 })
        }
      },
    },
  },
})
