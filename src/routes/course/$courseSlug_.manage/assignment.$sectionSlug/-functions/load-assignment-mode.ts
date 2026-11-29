import { createServerFn } from "@tanstack/react-start"

import { readCourseBySlugForAdmin } from "@/lib/db.server"
import { adminMiddleware } from "@/lib/utils"

import { readAssignmentSectionBySlug } from "../../../$courseSlug/assignment/-lib/db.server"

export const loadAssignmentMode = createServerFn({ method: "GET" })
  .middleware([adminMiddleware])
  .validator((data: { courseSlug: string; sectionSlug: string }) => data)
  .handler(async ({ data }) => {
    const course = await readCourseBySlugForAdmin(data.courseSlug)
    if (!course) return null
    const section = await readAssignmentSectionBySlug(course.id, data.sectionSlug)
    if (!section) return null
    return {
      title: section.title,
      intervalHours: section.submissionIntervalHours,
      mode: section.evaluationType === "AI" ? ("AI" as const) : ("MANUAL" as const),
    }
  })
