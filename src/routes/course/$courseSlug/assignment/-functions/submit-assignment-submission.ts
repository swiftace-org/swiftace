import { createServerFn } from "@tanstack/react-start"

import { runInTransaction } from "@/lib/schema.server"
import { authMiddleware } from "@/lib/utils"
import { captureEvent, getSiteConfig, readCourseForViewer } from "@/lib/utils.server"

import { gradeNotebook } from "../-lib/ai-evaluation.server"
import {
  createAssignmentSubmission,
  lockSubmissionAttempts,
  readLastFinalAttempt,
  saveAiVerdict,
  readAssignmentSectionBySlug,
} from "../-lib/db.server"
import { validateSubmissionAnswers } from "../-lib/utils"
import { sendAssignmentEvaluationEmail } from "../../../$courseSlug_.manage/evaluate.$sectionSlug/-lib/utils.server"
import { createOrUpdateSectionCompletion } from "../../../-lib/db.server"
import { canOpenSection, toSubmissionRequirements } from "../../../-lib/utils"

type SubmitResult =
  | { submitted: true; isDraft: boolean }
  | {
      error: string
      /** A message per requirement id, so the form can mark the offending inputs. */
      fieldErrors?: Record<string, string>
    }

/**
 * Records one attempt at an assignment; nothing is overwritten, and the evaluation queue
 * reduces an enrollee's attempts to the effective one. Answers are rebuilt from the assignment's
 * own `submission_requirements`, so the stored JSON can only hold fields it asked for.
 */
export const submitAssignmentSubmission = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    (data: {
      courseSlug: string
      sectionSlug: string
      answers: Record<string, string>
      isDraft: boolean
    }) => data,
  )
  .handler(async ({ data, context }): Promise<SubmitResult> => {
    const { account } = context

    const viewer = await readCourseForViewer(data.courseSlug)
    if (!viewer) return { error: "This assignment could not be found." }

    const section = await readAssignmentSectionBySlug(viewer.course.id, data.sectionSlug)
    if (!section) return { error: "This assignment could not be found." }
    if (!canOpenSection(section, viewer)) {
      return { error: "This assignment could not be found." }
    }

    // An enrollment is what a subscription buys, so this is also where a lapsed subscriber is
    // turned away — `readCourseForViewer` ignores the rows a lapse soft-deleted.
    if (!viewer.isEnrolled) {
      return { error: "Enroll in this course to submit this assignment." }
    }

    const requirements = toSubmissionRequirements(section.submissionRequirements)
    if (!requirements.length) {
      return { error: "This assignment isn't accepting submissions." }
    }

    const answers = Object.fromEntries(
      requirements.map((requirement) => [
        requirement.id,
        (data.answers[requirement.id] ?? "").trim(),
      ]),
    )

    const fieldErrors = validateSubmissionAnswers(requirements, answers)
    if (Object.keys(fieldErrors).length) {
      return { error: "Fix the highlighted fields and submit again.", fieldErrors }
    }

    // `allow_draft` is read from the section rather than trusted from the form, so a draft
    // can't be parked outside the evaluation queue on an assignment that doesn't offer them.
    const isDraft = data.isDraft === true && !!section.allowDraft

    let submissionId: number
    try {
      const result = await runInTransaction(async (tx) => {
        if (!isDraft && section.submissionIntervalHours > 0) {
          await lockSubmissionAttempts(section.id, account.id, tx)
          const last = await readLastFinalAttempt(section.id, account.id, tx)
          if (last) {
            const remaining =
              last.getTime() + section.submissionIntervalHours * 3_600_000 - Date.now()
            if (remaining > 0)
              return { error: `You can submit again in ${Math.ceil(remaining / 60_000)} minutes.` }
          }
        }
        return createAssignmentSubmission(
          {
            courseId: viewer.course.id,
            sectionId: section.id,
            enrolleeId: account.id,
            assignment: answers,
            isDraft,
          },
          tx,
        )
      })
      if ("error" in result) return result
      submissionId = result.id
    } catch {
      console.error("submitAssignmentSubmission: failed to record the submission", {
        sectionId: section.id,
      })
      return { error: "Couldn't record your submission. Please try again." }
    }

    // A draft isn't in the evaluation queue yet, so only the real submission counts.
    if (!isDraft) {
      captureEvent(account.id, "assignment_submitted", {
        courseSlug: data.courseSlug,
        sectionSlug: data.sectionSlug,
      })
    }
    if (!isDraft && section.evaluationType === "AI") {
      try {
        await evaluateSubmission(section, viewer.course, account, submissionId, answers)
      } catch {
        // The attempt is already durable and available for instructor review.
        console.error("AI evaluation could not finish", { submissionId })
      }
    }
    return { submitted: true, isDraft }
  })

async function evaluateSubmission(
  section: NonNullable<Awaited<ReturnType<typeof readAssignmentSectionBySlug>>>,
  course: { slug: string; title: string },
  account: { email: string; name: string },
  submissionId: number,
  answers: Record<string, string>,
) {
  const {
    general: { supportEmail },
    integrations: { aiEvaluation, openai },
  } = await getSiteConfig()
  if (!aiEvaluation.enabled || !openai.enabled || !openai.apiKey) return
  const verdict = await gradeNotebook(section, answers, openai.apiKey, aiEvaluation.model)
  if (!verdict) return
  const graded = await runInTransaction(async (tx) => {
    const row = await saveAiVerdict(submissionId, verdict, tx)
    if (row && verdict.status === "PASS") await createOrUpdateSectionCompletion(row, tx)
    return !!row
  })
  if (!graded || !section.evaluationEmailAutomated) return
  const sent = await sendAssignmentEvaluationEmail({
    email: account.email,
    supportEmail,
    recipientName: account.name,
    status: verdict.status,
    courseSlug: course.slug,
    courseTitle: course.title,
    sectionSlug: section.slug,
    assignmentTitle: section.title,
    submissionId,
    comments: verdict.comments,
  })
  if (!sent.success) console.error("Could not email AI evaluation", { submissionId })
}
