import { randomUUID } from "node:crypto"

import { runInTransaction } from "@/lib/schema.server"
import { getSiteConfig } from "@/lib/utils.server"

import {
  sendAssignmentEvaluationEmail,
  sendAssignmentReviewEmail,
} from "../../../$courseSlug_.manage/evaluate.$sectionSlug/-lib/utils.server"
import { createOrUpdateSectionCompletion } from "../../../-lib/db.server"
import { getAiEvaluationFailure, gradeNotebook } from "./ai-evaluation.server"
import {
  AI_EVALUATION_FAILED,
  AI_EVALUATION_GRADED,
  AI_EVALUATION_REVIEW,
  AI_EVALUATION_RUNNING_PREFIX,
} from "./constants"
import {
  claimAiEvaluation,
  finishAiEvaluation,
  readAiEvaluation,
  type readAssignmentSectionBySlug,
} from "./db.server"

export async function validateAiEvaluation(
  section: Pick<
    NonNullable<Awaited<ReturnType<typeof readAssignmentSectionBySlug>>>,
    "description" | "resources" | "evaluationGuideInternal"
  >,
): Promise<{ error: string } | { apiKey: string; model: string }> {
  const {
    integrations: { aiEvaluation, openai },
  } = await getSiteConfig()
  if (
    !aiEvaluation.enabled ||
    !openai.enabled ||
    !openai.apiKey.trim() ||
    !aiEvaluation.model.trim()
  ) {
    return { error: "AI evaluation is unavailable for this assignment. Contact support." }
  }
  if (
    ![section.description, section.resources, section.evaluationGuideInternal].some((value) =>
      value?.trim(),
    )
  ) {
    return { error: "This assignment is missing its evaluation criteria. Contact support." }
  }
  return { apiKey: openai.apiKey, model: aiEvaluation.model.trim() }
}

export async function processNextAiEvaluation() {
  const claim = AI_EVALUATION_RUNNING_PREFIX + randomUUID()
  const job = await claimAiEvaluation(claim)
  if (!job) return
  const submission = await readAiEvaluation(job.id)
  if (!submission) return
  const { section, course, enrollee } = submission
  const config =
    section.evaluationType === "AI"
      ? await validateAiEvaluation(section)
      : {
          error:
            "This assignment no longer uses AI grading. Contact support for instructor review.",
        }

  const verdict =
    "error" in config
      ? { status: "ERROR" as const, comments: config.error }
      : await gradeNotebook(
          section,
          submission.answers as Record<string, string>,
          config.apiKey,
          config.model,
        ).catch((error) => ({ status: "ERROR" as const, comments: getAiEvaluationFailure(error) }))
  const graded = verdict.status === "PASS" || verdict.status === "FAIL"
  const saved = await runInTransaction(async (tx) => {
    const row = await finishAiEvaluation(
      job.id,
      claim,
      {
        assignmentStatus: graded ? verdict.status : "PENDING",
        internalStatus: graded
          ? AI_EVALUATION_GRADED
          : verdict.status === "REVIEW"
            ? AI_EVALUATION_REVIEW
            : AI_EVALUATION_FAILED,
        internalComments: graded ? null : verdict.comments,
        comments: graded ? verdict.comments : null,
      },
      tx,
    )
    if (row && verdict.status === "PASS") await createOrUpdateSectionCompletion(row, tx)
    return row
  })
  if (!saved) return

  const {
    general: { supportEmail },
  } = await getSiteConfig()
  if (verdict.status === "REVIEW" && supportEmail && job.siteUrl) {
    const sent = await sendAssignmentReviewEmail({
      email: supportEmail,
      siteUrl: job.siteUrl,
      courseSlug: course.slug,
      sectionSlug: section.slug,
      assignmentTitle: section.title,
      submissionId: job.id,
    })
    if (!sent.success)
      console.error("Could not send assignment review email", { submissionId: job.id })
  }
  if (
    (verdict.status === "PASS" || verdict.status === "FAIL") &&
    section.evaluationEmailAutomated &&
    job.siteUrl
  ) {
    const sent = await sendAssignmentEvaluationEmail({
      email: enrollee.email,
      siteUrl: job.siteUrl,
      supportEmail,
      recipientName: enrollee.name,
      status: verdict.status,
      courseSlug: course.slug,
      courseTitle: course.title,
      sectionSlug: section.slug,
      assignmentTitle: section.title,
      submissionId: job.id,
      comments: verdict.comments,
    })
    if (!sent.success) console.error("Could not email AI evaluation", { submissionId: job.id })
  }
}
