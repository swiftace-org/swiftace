import { Link, Text } from "@react-email/components"

import { EmailLayout } from "@/emails/email-layout"
import type { EmailBrand } from "@/types/site-config"

export default function AssignmentReviewEmail({
  brand,
  assignmentTitle,
  submissionId,
  reviewUrl,
}: {
  brand: EmailBrand
  assignmentTitle: string
  submissionId: number
  reviewUrl: string
}) {
  return (
    <EmailLayout brand={brand} preview="An assignment submission needs instructor review">
      <Text>
        Submission {submissionId} for {assignmentTitle} needs instructor review.
      </Text>
      <Link href={reviewUrl}>Open the evaluation queue</Link>
    </EmailLayout>
  )
}
