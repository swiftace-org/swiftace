import { createFileRoute, notFound, useRouter } from "@tanstack/react-router"
import { useState } from "react"

import { BlueLink } from "@/components/blue-link"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Skeleton } from "@/components/ui/skeleton"
import { toast } from "@/components/ui/toast"
import { toSubmitErrorMessage } from "@/lib/utils"

import { loadAssignmentMode } from "./assignment.$sectionSlug/-functions/load-assignment-mode"
import { submitAssignmentMode } from "./assignment.$sectionSlug/-functions/submit-assignment-mode"

export const Route = createFileRoute("/course/$courseSlug_/manage/assignment/$sectionSlug")({
  loader: async ({ params }) => {
    const assignment = await loadAssignmentMode({ data: params })
    if (!assignment) throw notFound()
    return assignment
  },
  remountDeps: ({ params }) => params,
  pendingComponent: () => (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <Skeleton className="h-7 w-72" />
      <Skeleton className="h-5 w-32" />
      <Skeleton className="h-12 w-64" />
      <Skeleton className="h-12 w-80" />
      <Skeleton className="h-9 w-16" />
    </div>
  ),
  component: ManageAssignmentPage,
})

function ManageAssignmentPage() {
  const params = Route.useParams()
  const assignment = Route.useLoaderData()
  const router = useRouter()
  const [hours, setHours] = useState(String(assignment.intervalHours))
  const [mode, setMode] = useState(assignment.mode)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  async function save(event: React.FormEvent) {
    event.preventDefault()
    setSaving(true)
    setError(undefined)
    try {
      const result = await submitAssignmentMode({
        data: { ...params, mode, intervalHours: Number(hours) },
      })
      if (result.error) {
        setError(result.error)
        return
      }
      await router.invalidate()
      toast.add({ type: "success", description: "Assignment settings saved." })
    } catch (cause) {
      setError(toSubmitErrorMessage(cause, "Could not save the evaluation mode."))
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <h1 className="text-xl font-semibold">{assignment.title}</h1>
      <form onSubmit={save}>
        <FieldGroup className="gap-5">
          <FieldSet>
            <FieldLegend>Evaluation mode</FieldLegend>
            <RadioGroup
              value={mode}
              onValueChange={(value) => {
                if (value === "AI" || value === "MANUAL") setMode(value)
              }}
              aria-label="Evaluation mode"
            >
              <Field orientation="horizontal">
                <RadioGroupItem id="manual" value="MANUAL" />
                <FieldContent>
                  <FieldLabel htmlFor="manual">Manual</FieldLabel>
                  <FieldDescription>An instructor reviews each submission.</FieldDescription>
                </FieldContent>
              </Field>
              <Field orientation="horizontal">
                <RadioGroupItem id="ai" value="AI" />
                <FieldContent>
                  <FieldLabel htmlFor="ai">AI</FieldLabel>
                  <FieldDescription>
                    Review public Colab notebooks against the assignment and return a grade with
                    feedback. Submissions that need an instructor stay pending.
                  </FieldDescription>
                </FieldContent>
              </Field>
            </RadioGroup>
          </FieldSet>
          {mode === "AI" && !assignment.available && (
            <FieldDescription>
              Enable OpenAI and AI evaluation in{" "}
              <BlueLink colored to="/manage/config" search={{ tab: "integrations" }}>
                site integrations
              </BlueLink>{" "}
              to grade new submissions.
            </FieldDescription>
          )}
          <Field>
            <FieldLabel htmlFor="interval">Hours between submissions</FieldLabel>
            <Input
              required
              id="interval"
              type="number"
              min={0}
              max={2147483647}
              step={1}
              value={hours}
              className="max-w-32"
              onChange={(event) => setHours(event.target.value)}
            />
            <FieldDescription>
              Each learner can submit once per interval. Enter 0 for unlimited submissions. Drafts
              are always exempt.
            </FieldDescription>
          </Field>
          <FieldError>{error}</FieldError>
          <Button
            type="submit"
            className="self-start"
            disabled={
              saving || (mode === assignment.mode && Number(hours) === assignment.intervalHours)
            }
          >
            {saving ? "Saving..." : "Save"}
          </Button>
        </FieldGroup>
      </form>
    </div>
  )
}
