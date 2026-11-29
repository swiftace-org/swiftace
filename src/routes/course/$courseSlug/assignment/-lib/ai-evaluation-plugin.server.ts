import { definePlugin } from "nitro"

import { processNextAiEvaluation } from "./ai-evaluation-queue.server"

export default definePlugin((app) => {
  let processing = false
  const timer = setInterval(async () => {
    if (processing) return
    processing = true
    try {
      await processNextAiEvaluation()
    } catch {
      console.error("Assignment evaluation worker could not process the queue")
    } finally {
      processing = false
    }
  }, 5000)
  timer.unref()
  app.hooks.hook("close", () => clearInterval(timer))
})
