import { and, eq } from "drizzle-orm"

import { courseSections, courses, db } from "@/lib/schema.server"

export async function updateAssignmentMode(
  courseSlug: string,
  sectionSlug: string,
  mode: "AI" | "MANUAL",
  submissionIntervalHours: number,
) {
  const [section] = await db
    .update(courseSections)
    .set({ evaluationType: mode, submissionIntervalHours })
    .from(courses)
    .where(
      and(
        eq(courseSections.courseId, courses.id),
        eq(courses.slug, courseSlug),
        eq(courses.deleted, false),
        eq(courseSections.slug, sectionSlug),
        eq(courseSections.sectionType, "ASSIGNMENT"),
        eq(courseSections.deleted, false),
      ),
    )
    .returning({ id: courseSections.id })
  return section
}
