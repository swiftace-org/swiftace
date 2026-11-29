import { useRouter } from "@tanstack/react-router"
import { useEffect, useState } from "react"

import { Markdown } from "@/components/markdown"
import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/toast"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { formatRelativeTime, toSubmitErrorMessage } from "@/lib/utils"
import type { LearnerSubmission } from "@/types/assignment"

import { submitRetryAiEvaluation } from "../-functions/submit-retry-ai-evaluation"
import { SubmissionDetails } from "../../../-components/submission-details"
import { SubmissionStatusBadge } from "../../../-components/submission-status-badge"

const dateTimeFormatter = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
})

/**
 * Every attempt this enrollee has made, newest first — not just the effective one, so a
 * resubmission after a fail still shows what the fail said. Cards rather than the legacy table:
 * an answer can be an essay, and feedback usually is.
 */
export function SubmissionHistory({
  submissions,
  courseSlug,
  sectionSlug,
}: {
  submissions: LearnerSubmission[]
  courseSlug: string
  sectionSlug: string
}) {
  const router = useRouter()
  const [retrying, setRetrying] = useState(false)
  const latest = submissions.find((submission) => submission.status !== "DRAFT")
  const isProcessing = submissions.some((submission) => submission.aiEvaluation === "processing")
  useEffect(() => {
    if (!isProcessing) return
    const timer = setInterval(() => void router.invalidate(), 5000)
    return () => clearInterval(timer)
  }, [router, isProcessing])

  async function retry(submissionId: number) {
    setRetrying(true)
    try {
      const result = await submitRetryAiEvaluation({
        data: { courseSlug, sectionSlug, submissionId },
      })
      if ("error" in result) {
        toast.add({ type: "error", description: result.error })
        return
      }
      await router.invalidate()
    } catch (error) {
      toast.add({
        type: "error",
        description: toSubmitErrorMessage(error, "Could not retry grading."),
      })
    } finally {
      setRetrying(false)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">Your submissions</h2>
      {submissions.map((submission) => (
        <div key={submission.id} className="flex flex-col gap-3 rounded-lg border p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SubmissionStatusBadge status={submission.status} />
            <Tooltip>
              <TooltipTrigger className="cursor-default text-sm text-muted-foreground">
                {/* Server and browser can land on either side of a minute boundary. */}
                <span suppressHydrationWarning>{formatRelativeTime(submission.submittedAt)}</span>
              </TooltipTrigger>
              <TooltipContent>
                {dateTimeFormatter.format(new Date(submission.submittedAt))}
              </TooltipContent>
            </Tooltip>
          </div>

          <SubmissionDetails fields={submission.fields} />

          {submission.aiEvaluation === "review" && (
            <p className="text-sm text-muted-foreground">Waiting for instructor review.</p>
          )}
          {submission.aiEvaluation === "failed" && (
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">
                {submission.evaluationIssue} This attempt does not count toward the submission
                limit.
              </p>
              {submission.id === latest?.id && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={retrying}
                  onClick={() => void retry(submission.id)}
                >
                  {retrying ? "Retrying..." : "Retry grading"}
                </Button>
              )}
            </div>
          )}
          {(submission.commentsHtml || submission.plainComments) && (
            <div className="flex flex-col gap-1 border-t pt-3">
              <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                Feedback
              </p>
              {submission.plainComments ? (
                <p className="text-sm whitespace-pre-wrap break-words">
                  {submission.plainComments}
                </p>
              ) : (
                <Markdown markup={submission.commentsHtml ?? ""} className="prose-sm" />
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
