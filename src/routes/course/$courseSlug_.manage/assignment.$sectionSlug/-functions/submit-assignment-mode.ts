import { createServerFn } from "@tanstack/react-start"

import { adminMiddleware } from "@/lib/utils"

import { updateAssignmentMode } from "../-lib/db.server"

export const submitAssignmentMode = createServerFn({ method: "POST" })
  .middleware([adminMiddleware])
  .validator(
    (data: {
      courseSlug: string
      sectionSlug: string
      mode: "AI" | "MANUAL"
      intervalHours: number
    }) => data,
  )
  .handler(async ({ data }) => {
    if (data.mode !== "AI" && data.mode !== "MANUAL")
      return { error: "Choose a valid evaluation mode." }
    if (
      !Number.isInteger(data.intervalHours) ||
      data.intervalHours < 0 ||
      data.intervalHours > 2147483647
    )
      return { error: "Enter a valid number of hours." }
    try {
      const section = await updateAssignmentMode(
        data.courseSlug,
        data.sectionSlug,
        data.mode,
        data.intervalHours,
      )
      return section ? { saved: true } : { error: "Assignment could not be found." }
    } catch {
      return { error: "Could not save the evaluation mode. Please try again." }
    }
  })
