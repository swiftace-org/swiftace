import { createServerFn } from "@tanstack/react-start"

import { adminMiddleware } from "@/lib/utils"
import { clearSiteConfigCache } from "@/lib/utils.server"
import type { CourseNoticeSettings } from "@/types/site-config"

import { upsertSiteConfigSection } from "../-lib/db.server"
import { toCourseNoticeSettings } from "../-lib/utils"

export const submitCourseNotice = createServerFn({ method: "POST" })
  .middleware([adminMiddleware])
  .validator((data: { values: CourseNoticeSettings }) => data)
  .handler(async ({ data }) => {
    const result = toCourseNoticeSettings(data.values)
    if ("error" in result) return result

    try {
      await upsertSiteConfigSection("courseNotice", result.settings)
    } catch (error) {
      console.error("submitCourseNotice: save failed", error)
      return { error: "Could not save the course notice. Please try again." }
    }
    clearSiteConfigCache()
    return result
  })
