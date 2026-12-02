import { Button } from "@/components/ui/button"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import type { CourseNoticeSettings } from "@/types/site-config"

import { submitCourseNotice } from "../-functions/submit-course-notice"
import { COURSE_NOTICE_MAX_LENGTH } from "../-lib/constants"
import { useSettingsForm } from "../-lib/hooks"
import { toCourseNoticeSettings } from "../-lib/utils"

export function CourseNoticeForm({ settings }: { settings: CourseNoticeSettings }) {
  const { values, setValues, isSaving, error, handleSubmit } = useSettingsForm({
    settings,
    check: toCourseNoticeSettings,
    submit: submitCourseNotice,
    name: "course notice",
  })

  return (
    <form onSubmit={handleSubmit}>
      <FieldSet className="gap-3">
        <FieldLegend variant="label">Course notice</FieldLegend>
        <FieldDescription>
          Stays at the bottom of course pages for enrolled learners.
        </FieldDescription>
        <FieldGroup className="gap-5">
          <Field orientation="horizontal">
            <Switch
              id="config-course-notice-enabled"
              checked={values.enabled}
              onCheckedChange={(enabled) => setValues((current) => ({ ...current, enabled }))}
            />
            <FieldLabel htmlFor="config-course-notice-enabled">Show course notice</FieldLabel>
          </Field>
          <Field>
            <FieldLabel htmlFor="config-course-notice-message">Notice message</FieldLabel>
            <Textarea
              id="config-course-notice-message"
              required={values.enabled}
              maxLength={COURSE_NOTICE_MAX_LENGTH}
              rows={2}
              value={values.message}
              onChange={(event) => {
                const message = event.target.value
                setValues((current) => ({ ...current, message }))
              }}
            />
          </Field>
          <FieldError>{error}</FieldError>
          <Button type="submit" className="self-start" disabled={isSaving}>
            {isSaving ? "Saving..." : "Save course notice"}
          </Button>
        </FieldGroup>
      </FieldSet>
    </form>
  )
}
