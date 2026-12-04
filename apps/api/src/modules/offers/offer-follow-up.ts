import type { Prisma } from '../../generated/prisma/client';

/** 大盘待办与 Offer 待跟进列表共用，含尚未被读取并标记失效的记录。 */
export function offerFollowUpWhere(now: Date, departments: string[] | null): Prisma.OfferWhereInput {
  return {
    application: { status: 'ACTIVE', ...(departments ? { job: { departmentId: { in: departments } } } : {}) },
    decision: null,
    OR: [
      { status: 'DRAFT' },
      { status: 'EXPIRED', extendedOnce: false },
      { status: 'SENT', expiresAt: { lte: now }, extendedOnce: false },
      { status: 'SENT', expiresAt: { gt: now, lte: new Date(now.getTime() + 86_400_000) } },
    ],
  };
}
