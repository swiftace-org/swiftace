import { createFileRoute, notFound, useRouter } from "@tanstack/react-router"
import { useState } from "react"

import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select"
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
      <Skeleton className="h-9 w-32" />
      <Skeleton className="h-5 w-48" />
      <Skeleton className="h-9 w-32" />
      <Skeleton className="h-5 w-56" />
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
          <Field>
            <FieldLabel htmlFor="evaluation-mode">Evaluation mode</FieldLabel>
            <Select
              items={{ MANUAL: "Manual", AI: "AI" }}
              value={mode}
              onValueChange={(value) => {
                if (value) setMode(value)
              }}
            >
              <SelectTrigger id="evaluation-mode" className="w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="MANUAL">Manual</SelectItem>
                <SelectItem value="AI">AI</SelectItem>
              </SelectContent>
            </Select>
          </Field>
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
            <FieldDescription>Enter 0 for unlimited submissions.</FieldDescription>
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
