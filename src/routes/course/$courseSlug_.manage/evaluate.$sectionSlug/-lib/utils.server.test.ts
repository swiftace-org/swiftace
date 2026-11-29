import { expect, it, vi } from "vite-plus/test"

import { sendSesEmail } from "@/lib/utils.server"

import { sendAssignmentEvaluationEmail } from "./utils.server"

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
