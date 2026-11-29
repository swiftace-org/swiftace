import { createServerFn } from "@tanstack/react-start"

import { adminMiddleware } from "@/lib/utils"

import { updateAssignmentMode } from "../-lib/db.server"

export const submitAssignmentMode = createServerFn({ method: "POST" })
  .middleware([adminMiddleware])
  .validator((data: { courseSlug: string; sectionSlug: string; mode: "AI" | "MANUAL" }) => data)
  .handler(async ({ data }) => {
    if (data.mode !== "AI" && data.mode !== "MANUAL")
      return { error: "Choose a valid evaluation mode." }
    try {
      const section = await updateAssignmentMode(data.courseSlug, data.sectionSlug, data.mode)
      return section ? { saved: true } : { error: "Assignment could not be found." }
    } catch {
      return { error: "Could not save the evaluation mode. Please try again." }
    }
  })
