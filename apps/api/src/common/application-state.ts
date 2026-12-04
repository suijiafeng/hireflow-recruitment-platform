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
