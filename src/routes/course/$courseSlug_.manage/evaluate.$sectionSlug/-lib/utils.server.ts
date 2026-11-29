import AssignmentEvaluationEmail from "@/emails/assignment-evaluation-email"
import AssignmentReviewEmail from "@/emails/assignment-review-email"
import { getSiteUrl, readEmailBrand, sendSesEmail } from "@/lib/utils.server"

export async function sendAssignmentEvaluationEmail({
  email,
  supportEmail,
  siteUrl = getSiteUrl(),
  recipientName,
  status,
  courseSlug,
  courseTitle,
  sectionSlug,
  assignmentTitle,
  submissionId,
  comments,
}: {
  email: string
  supportEmail?: string
  siteUrl?: string
  recipientName: string
  status: "PASS" | "FAIL"
  courseSlug: string
  courseTitle: string
  sectionSlug: string
  assignmentTitle: string
  submissionId: number
  comments: string | null
}): Promise<{ success: true } | { success: false; error: unknown }> {
  const courseUrl = `${siteUrl}/course/${courseSlug}`

  return sendSesEmail({
    to: email,
    cc: supportEmail && supportEmail.toLowerCase() !== email.toLowerCase() ? [supportEmail] : [],
    subject: `Evaluation result for ${assignmentTitle} — ${courseTitle}`,
    reactBody: AssignmentEvaluationEmail({
      brand: await readEmailBrand(siteUrl),
      recipientName,
      status,
      assignmentTitle,
      assignmentUrl: `${courseUrl}/assignment/${sectionSlug}`,
      courseTitle,
      courseUrl,
      submissionId,
      comments,
    }),
  })
}

export async function sendAssignmentReviewEmail({
  email,
  siteUrl,
  courseSlug,
  sectionSlug,
  assignmentTitle,
  submissionId,
}: {
  email: string
  siteUrl: string
  courseSlug: string
  sectionSlug: string
  assignmentTitle: string
  submissionId: number
}) {
  const url = `${siteUrl}/course/${courseSlug}/manage/evaluate/${sectionSlug}`
  return sendSesEmail({
    to: email,
    subject: `Instructor review needed for ${assignmentTitle}`,
    reactBody: AssignmentReviewEmail({
      brand: await readEmailBrand(siteUrl),
      assignmentTitle,
      submissionId,
      reviewUrl: url,
    }),
  })
}
