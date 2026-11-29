import { createServerFn } from "@tanstack/react-start"

import { runInTransaction } from "@/lib/schema.server"
import { authMiddleware } from "@/lib/utils"
import { getSiteUrl, readCourseForViewer } from "@/lib/utils.server"

import { validateAiEvaluation } from "../-lib/ai-evaluation-queue.server"
import {
  lockSubmissionAttempts,
  readAssignmentSectionBySlug,
  readSubmissionCooldown,
  requeueAiEvaluation,
} from "../-lib/db.server"
import { formatCooldownError } from "../-lib/utils"
import { canOpenSection } from "../../../-lib/utils"

export const submitRetryAiEvaluation = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((data: { courseSlug: string; sectionSlug: string; submissionId: number }) => data)
  .handler(async ({ data, context }) => {
    if (!Number.isSafeInteger(data.submissionId) || data.submissionId < 1)
      return { error: "Submission could not be found." }
    const viewer = await readCourseForViewer(data.courseSlug)
    if (!viewer?.isEnrolled) return { error: "Enroll in this course to retry grading." }
    const section = await readAssignmentSectionBySlug(viewer.course.id, data.sectionSlug)
    if (!section || !canOpenSection(section, viewer) || section.evaluationType !== "AI")
      return { error: "AI evaluation is unavailable for this assignment." }
    const configuration = await validateAiEvaluation(section)
    if ("error" in configuration) return configuration
    try {
      return await runInTransaction(async (tx) => {
        const learner = context.account.id
        await lockSubmissionAttempts(section.id, learner, tx)
        const error = formatCooldownError(
          await readSubmissionCooldown(section.id, learner, tx, data.submissionId),
        )
        if (error) return { error }
        const job = await requeueAiEvaluation(
          data.submissionId,
          section.id,
          learner,
          getSiteUrl(),
          tx,
        )
        return job
          ? { queued: true }
          : {
              error:
                "Only the latest failed attempt can be retried. Wait at least one minute after a grading failure.",
            }
      })
    } catch {
      return { error: "Could not retry grading. Please try again." }
    }
  })
