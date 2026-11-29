import { and, asc, desc, eq, like, lte, ne, notExists, or, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"

import { DEFAULT_RESULTS_LIMIT } from "@/lib/db.server"
import {
  accounts,
  courses,
  courseAssignmentSubmissions,
  courseSections,
  db,
  type Queryable,
} from "@/lib/schema.server"

import {
  AI_EVALUATION_FAILED,
  AI_EVALUATION_QUEUED,
  AI_EVALUATION_RUNNING_PREFIX,
  SUBMISSION_COOLDOWN_MS,
} from "./constants"

const attempts = courseAssignmentSubmissions

/**
 * The assignment behind a section slug, with everything its submission form needs. Separate from
 * `readCourseSectionsBySlugs`, which feeds the sidebar for every section at once, because
 * `submission_requirements` and the evaluation guide are only wanted on this page.
 */
export async function readAssignmentSectionBySlug(courseId: number, slug: string) {
  const [section] = await db
    .select({
      id: courseSections.id,
      slug: courseSections.slug,
      title: courseSections.title,
      visibility: courseSections.visibility,
      alwaysOpen: courseSections.alwaysOpen,
      submissionRequirements: courseSections.submissionRequirements,
      description: courseSections.description,
      resources: courseSections.resources,
      evaluationType: courseSections.evaluationType,
      evaluationEmailAutomated: courseSections.evaluationEmailAutomated,
      allowDraft: courseSections.allowDraft,
      evaluationGuideInternal: courseSections.evaluationGuideInternal,
    })
    .from(courseSections)
    .where(
      and(
        eq(courseSections.courseId, courseId),
        eq(courseSections.slug, slug),
        eq(courseSections.deleted, false),
        eq(courseSections.sectionType, "ASSIGNMENT"),
      ),
    )
    .limit(1)

  return section ?? null
}

/**
 * One enrollee's own submissions, newest first. Unlike the evaluation pages this doesn't reduce to
 * an effective submission: the point of a history is that every attempt is listed.
 */
export async function readEnrolleeAssignmentSubmissions(
  sectionId: number,
  enrolleeId: number,
): Promise<
  {
    id: number
    createdAt: Date
    answers: unknown
    assignmentStatus: string | null
    isDraft: boolean
    comments: string | null
    internalStatus: string | null
    internalComments: string | null
  }[]
> {
  return db
    .select({
      id: courseAssignmentSubmissions.id,
      createdAt: courseAssignmentSubmissions.createdAt,
      answers: courseAssignmentSubmissions.assignment,
      assignmentStatus: courseAssignmentSubmissions.assignmentStatus,
      isDraft: courseAssignmentSubmissions.isDraft,
      comments: attempts.comments,
      internalStatus: attempts.internalStatus,
      internalComments: attempts.internalComments,
    })
    .from(courseAssignmentSubmissions)
    .where(
      and(
        eq(courseAssignmentSubmissions.sectionId, sectionId),
        eq(courseAssignmentSubmissions.enrolleeId, enrolleeId),
        eq(courseAssignmentSubmissions.deleted, false),
      ),
    )
    .orderBy(desc(courseAssignmentSubmissions.createdAt), desc(courseAssignmentSubmissions.id))
    .limit(DEFAULT_RESULTS_LIMIT)
}

/**
 * Records an attempt. Every attempt is its own row, since the evaluation pages reduce them to one
 * effective submission themselves. `assignment_status` is left NULL rather than PENDING, matching
 * the legacy app — `EFFECTIVE_STATUS` reads the two as the same thing.
 */
export async function createAssignmentSubmission(
  values: {
    courseId: number
    sectionId: number
    enrolleeId: number
    assignment: Record<string, string>
    isDraft: boolean
    evaluationSiteUrl?: string
  },
  tx: Queryable = db,
): Promise<{ id: number }> {
  const { evaluationSiteUrl, ...attempt } = values
  const [submission] = await tx
    .insert(attempts)
    .values({
      ...attempt,
      assignmentStatus: evaluationSiteUrl ? "PROCESSING" : null,
      internalStatus: evaluationSiteUrl ? AI_EVALUATION_QUEUED : null,
      internalComments: evaluationSiteUrl ?? null,
    })
    .returning({ id: courseAssignmentSubmissions.id })

  return submission
}

export async function claimAiEvaluation(claim: string) {
  const next = alias(attempts, "next_submission")
  const [job] = await db
    .update(attempts)
    .set({ internalStatus: claim })
    .where(
      eq(
        attempts.id,
        db
          .select({ id: next.id })
          .from(next)
          .where(
            and(
              eq(next.assignmentStatus, "PROCESSING"),
              eq(next.deleted, false),
              eq(next.isDraft, false),
              or(
                eq(next.internalStatus, AI_EVALUATION_QUEUED),
                and(
                  like(next.internalStatus, `${AI_EVALUATION_RUNNING_PREFIX}%`),
                  lte(next.updatedAt, sql`(now() at time zone 'utc') - interval '5 minutes'`),
                ),
              ),
            ),
          )
          .orderBy(asc(next.updatedAt))
          .limit(1)
          .for("update", { skipLocked: true }),
      ),
    )
    .returning({ id: attempts.id, siteUrl: attempts.internalComments })
  return job
}

export async function readAiEvaluation(id: number) {
  const [row] = await db
    .select({
      answers: attempts.assignment,
      section: {
        slug: courseSections.slug,
        title: courseSections.title,
        description: courseSections.description,
        resources: courseSections.resources,
        evaluationGuideInternal: courseSections.evaluationGuideInternal,
        evaluationEmailAutomated: courseSections.evaluationEmailAutomated,
        evaluationType: courseSections.evaluationType,
      },
      course: { slug: courses.slug, title: courses.title },
      enrollee: { name: accounts.name, email: accounts.email },
    })
    .from(attempts)
    .innerJoin(courseSections, eq(attempts.sectionId, courseSections.id))
    .innerJoin(courses, eq(attempts.courseId, courses.id))
    .innerJoin(accounts, eq(attempts.enrolleeId, accounts.id))
    .where(eq(attempts.id, id))
  return row
}

export async function finishAiEvaluation(
  id: number,
  claim: string,
  result: {
    assignmentStatus: string
    internalStatus: string
    internalComments: string | null
    comments: string | null
  },
  tx: Queryable,
) {
  const [row] = await tx
    .update(attempts)
    .set(result)
    .where(
      and(
        eq(attempts.id, id),
        eq(attempts.assignmentStatus, "PROCESSING"),
        eq(attempts.internalStatus, claim),
        eq(attempts.deleted, false),
      ),
    )
    .returning({
      sectionId: attempts.sectionId,
      enrolleeId: attempts.enrolleeId,
      completedAt: attempts.createdAt,
    })
  return row
}

export async function requeueAiEvaluation(
  id: number,
  sectionId: number,
  enrolleeId: number,
  siteUrl: string,
  tx: Queryable,
) {
  const newer = alias(attempts, "newer_submission")
  const [row] = await tx
    .update(attempts)
    .set({
      assignmentStatus: "PROCESSING",
      internalStatus: AI_EVALUATION_QUEUED,
      internalComments: siteUrl,
    })
    .where(
      and(
        eq(attempts.id, id),
        eq(attempts.sectionId, sectionId),
        eq(attempts.enrolleeId, enrolleeId),
        eq(attempts.assignmentStatus, "PENDING"),
        eq(attempts.internalStatus, AI_EVALUATION_FAILED),
        eq(attempts.deleted, false),
        eq(attempts.isDraft, false),
        // Allow a retry of the latest final attempt only, with a short backoff after failures.
        lte(attempts.updatedAt, sql`(now() at time zone 'utc') - interval '1 minute'`),
        notExists(
          tx
            .select({ id: newer.id })
            .from(newer)
            .where(
              and(
                eq(newer.sectionId, sectionId),
                eq(newer.enrolleeId, enrolleeId),
                eq(newer.deleted, false),
                eq(newer.isDraft, false),
                sql`${newer.id} > ${id}`,
              ),
            ),
        ),
      ),
    )
    .returning({ id: attempts.id })
  return row
}

export async function lockSubmissionAttempts(sectionId: number, enrolleeId: number, tx: Queryable) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`assignment:${sectionId}:${enrolleeId}`}, 0))`,
  )
}

export async function readSubmissionCooldown(
  sectionId: number,
  enrolleeId: number,
  tx: Queryable,
  retryId?: number,
) {
  const [row] = await tx
    .select({
      pending: sql<boolean>`${attempts.assignmentStatus} is not distinct from 'PROCESSING'
      and coalesce(${attempts.internalStatus} = ${AI_EVALUATION_QUEUED} or
        ${attempts.internalStatus} like ${AI_EVALUATION_RUNNING_PREFIX + "%"}, false)`,
      minutes: sql<number>`ceil(extract(epoch from (
      ${attempts.createdAt} + ${SUBMISSION_COOLDOWN_MS} * interval '1 millisecond'
      - (now() at time zone 'utc')
    )) / 60)::integer`,
    })
    .from(attempts)
    .where(
      and(
        eq(attempts.sectionId, sectionId),
        eq(attempts.enrolleeId, enrolleeId),
        eq(attempts.deleted, false),
        eq(attempts.isDraft, false),
        retryId === undefined ? undefined : ne(attempts.id, retryId),
        sql`${attempts.internalStatus} is distinct from ${AI_EVALUATION_FAILED}`,
      ),
    )
    .orderBy(desc(attempts.createdAt), desc(attempts.id))
    .limit(1)
  return row
}
