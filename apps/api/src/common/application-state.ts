import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client';

export function assertApplicationActive(application: { status: string }) {
  if (application.status !== 'ACTIVE') {
    throw new BadRequestException('该应聘已结束，不能继续操作');
  }
}

/** 与排期、淘汰使用同一应聘行锁，防止检查之后被结束的流程继续写入。 */
export async function lockActiveApplication(tx: Prisma.TransactionClient, id: string) {
  const rows = await tx.$queryRaw<Array<{ id: string; status: string }>>`
    SELECT id, status FROM "Application" WHERE id = ${id} FOR UPDATE
  `;
  const application = rows[0];
  if (!application) throw new NotFoundException('应聘记录不存在');
  assertApplicationActive(application);
}

/** 在应聘终态事务中释放待进行的面试；已到约定时间的场次保留为已完成。 */
export async function closePendingInterviews(tx: Prisma.TransactionClient, applicationId: string) {
  const now = new Date();
  await tx.interview.updateMany({
    where: { applicationId, status: 'SCHEDULED', scheduledAt: { lte: now } },
    data: { status: 'COMPLETED' },
  });
  const canceled = await tx.interview.updateManyAndReturn({
    where: { applicationId, status: 'SCHEDULED' },
    data: { status: 'CANCELED' },
    select: { id: true },
  });
  const ids = canceled.map((interview) => interview.id);
  if (ids.length) {
    await tx.interviewerSlot.updateMany({ where: { bookedBy: { in: ids } }, data: { bookedBy: null } });
  }
  return ids;
}
