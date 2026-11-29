import { expect, it, vi } from "vite-plus/test"

import { sendSesEmail } from "@/lib/utils.server"

import { sendAssignmentEvaluationEmail, sendAssignmentReviewEmail } from "./utils.server"

vi.mock("@/lib/utils.server", () => ({
  getSiteUrl: () => "https://example.com",
  readEmailBrand: async () => ({ siteName: "Academy", logoUrl: "" }),
  sendSesEmail: vi.fn().mockResolvedValue({ success: true }),
}))

it.each([
  { supportEmail: "support@example.com", cc: ["support@example.com"] },
  { supportEmail: undefined, cc: [] },
  { supportEmail: "", cc: [] },
  { supportEmail: "Learner@example.com", cc: [] },
])("addresses grading emails with support address $supportEmail", async ({ supportEmail, cc }) => {
  await sendAssignmentEvaluationEmail({
    email: "learner@example.com",
    supportEmail,
    recipientName: "Learner",
    status: "PASS",
    courseSlug: "python",
    courseTitle: "Python",
    sectionSlug: "analysis",
    assignmentTitle: "Analysis",
    submissionId: 1,
    comments: "Well done.",
  })
  expect(sendSesEmail).toHaveBeenLastCalledWith(
    expect.objectContaining({ to: "learner@example.com", cc }),
  )
})

it("emails support with a link to review the submission", async () => {
  await sendAssignmentReviewEmail({
    email: "support@example.com",
    siteUrl: "https://example.com",
    courseSlug: "python",
    sectionSlug: "analysis",
    assignmentTitle: "Analysis",
    submissionId: 42,
  })
  expect(sendSesEmail).toHaveBeenLastCalledWith(
    expect.objectContaining({
      to: "support@example.com",
      subject: "Instructor review needed for Analysis",
      reactBody: expect.objectContaining({
        props: expect.objectContaining({
          children: expect.arrayContaining([
            expect.objectContaining({
              props: expect.objectContaining({
                href: "https://example.com/course/python/manage/evaluate/analysis",
              }),
            }),
          ]),
        }),
      }),
    }),
  )
})
