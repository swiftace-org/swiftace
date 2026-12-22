import { PENDING_SUBSCRIPTION_STATUSES } from "@/lib/config"
import { readActiveSubscriptionByAccountId } from "@/lib/db.server"
import type { Transaction } from "@/lib/schema.server"

import { restoreLapsedCourseEnrollments, softDeleteLapsedCourseEnrollments } from "./db.server"

// A lapse at one provider must not revoke access still granted by another subscription.
export async function reconcileSubscriptionAccess(
  accountId: number,
  status: string,
  tx: Transaction,
) {
  if (await readActiveSubscriptionByAccountId(accountId, tx)) {
    await restoreLapsedCourseEnrollments(accountId, tx)
  } else if (!PENDING_SUBSCRIPTION_STATUSES.includes(status)) {
    await softDeleteLapsedCourseEnrollments(accountId, tx)
  }
}
