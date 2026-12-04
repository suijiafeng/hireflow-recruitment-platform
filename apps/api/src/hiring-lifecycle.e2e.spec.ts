import { bootTestApp, createApplication, expectOk, type TestApp } from './test-utils/app';

/** 真实 HTTP + 临时数据库：结束/重新激活不能绕过招聘阶段的状态约束。 */
describe('招聘生命周期边界 e2e', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootTestApp();
    await t.login();
  }, 60_000);
  afterAll(() => t?.stop());
  const offerFor = async (id: string) =>
    expectOk(
      await t.call('POST', '/offers', {
        applicationId: id,
        salaryBase: 25000,
        startDate: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
      }),
    ).body;
  const linkFor = async (id: string) =>
    expectOk(await t.call('POST', `/applications/${id}/portal-link`, {})).body.token as string;
  const reject = async (id: string) =>
    expectOk(await t.call('POST', `/applications/${id}/reject`, { reason: '技能不符' }));
  const info = {
    idNumber: '11010519900307888X',
    bankName: '测试银行',
    bankAccount: '6225880112345678',
    address: '测试市测试区测试路 1 号',
    emergencyContact: '测试联系人',
    emergencyPhone: '13900002222',
  };

  it('手工新增应聘不能跳过 Offer 直接进入入职阶段', async () => {
    const f = await createApplication(t, '阶段边界');
    const c = expectOk(await t.call('POST', '/candidates', { name: '越级候选人' })).body;
    const r = await t.call('POST', '/applications', {
      candidateId: c.id,
      jobId: f.jobId,
      stageId: f.stages[3].id,
    });
    expect(r.status).toBe(400);
    expect(await t.prisma.application.count({ where: { candidateId: c.id } })).toBe(0);
  });

  it('淘汰后旧门户不能接受 Offer，不能创建入职单', async () => {
    const f = await createApplication(t, '旧Offer');
    const o = await offerFor(f.applicationId);
    const token = await linkFor(f.applicationId);
    await reject(f.applicationId);
    const r = await t.call(
      'POST',
      `/portal/${token}/offer/respond`,
      { decision: 'ACCEPTED' },
      false,
    );
    expect(r.status).toBe(400);
    expect(await t.prisma.onboarding.count({ where: { applicationId: f.applicationId } })).toBe(0);
    expect((await t.prisma.offer.findUniqueOrThrow({ where: { id: o.id } })).decision).toBeNull();
  });

  it('淘汰后 HR 也不能代录答复或续期 Offer', async () => {
    const f = await createApplication(t, 'HR边界');
    const o = await offerFor(f.applicationId);
    await reject(f.applicationId);
    expect((await t.call('POST', `/offers/${o.id}/respond`, { decision: 'ACCEPTED' })).status).toBe(
      400,
    );
    expect((await t.call('POST', `/offers/${o.id}/extend`, {})).status).toBe(400);
  });

  it('已结束应聘不能继续提交资料、确认合同或访问入职问答', async () => {
    const f = await createApplication(t, '入职结束');
    await offerFor(f.applicationId);
    const token = await linkFor(f.applicationId);
    expectOk(
      await t.call('POST', `/portal/${token}/offer/respond`, { decision: 'ACCEPTED' }, false),
    );
    await reject(f.applicationId);
    expect((await t.call('PUT', `/portal/${token}/onboarding/info`, info, false)).status).toBe(400);
    expect(
      (
        await t.call(
          'POST',
          `/portal/${token}/onboarding/contract/sign`,
          { signerName: '入职结束' },
          false,
        )
      ).status,
    ).toBe(400);
    expect(
      (await t.call('POST', `/portal/${token}/onboarding/ask`, { question: '试用期多久' }, false))
        .status,
    ).toBe(400);
    const ob = await t.prisma.onboarding.findUniqueOrThrow({
      where: { applicationId: f.applicationId },
      include: { contract: true },
    });
    expect(ob.infoSubmittedAt).toBeNull();
    expect(ob.contract?.signStatus).toBe('PENDING');
  });

  it('资料齐全后被淘汰，HR 不能确认入职并复活成 HIRED', async () => {
    const f = await createApplication(t, '不能复活');
    await offerFor(f.applicationId);
    const token = await linkFor(f.applicationId);
    expectOk(
      await t.call('POST', `/portal/${token}/offer/respond`, { decision: 'ACCEPTED' }, false),
    );
    expectOk(await t.call('PUT', `/portal/${token}/onboarding/info`, info, false));
    expectOk(
      await t.call(
        'POST',
        `/portal/${token}/onboarding/contract/sign`,
        { signerName: '不能复活' },
        false,
      ),
    );
    const before = expectOk(await t.call('GET', '/analytics/todos')).body;
    const active = expectOk(await t.call('GET', `/analytics/funnel/${f.jobId}`)).body;
    expect(active.inFlow).toBe(1);
    await reject(f.applicationId);
    const after = expectOk(await t.call('GET', '/analytics/todos')).body;
    expect(after.onboardingReady).toBe(before.onboardingReady - 1);
    expect(after.onboardingInProgress).toBe(before.onboardingInProgress - 1);
    expect(expectOk(await t.call('GET', `/analytics/funnel/${f.jobId}`)).body.inFlow).toBe(0);
    const ob = await t.prisma.onboarding.findUniqueOrThrow({
      where: { applicationId: f.applicationId },
    });
    expect((await t.call('POST', `/onboardings/${ob.id}/complete`, {})).status).toBe(400);
    const detail = expectOk(await t.call('GET', `/onboardings/${ob.id}`)).body;
    expect(detail.ready).toBe(false);
    expect(
      (await t.prisma.application.findUniqueOrThrow({ where: { id: f.applicationId } })).status,
    ).toBe('REJECTED');
  });

  it('未在流程中的候选人发出的旧 Offer 不能在列表里继续显示可操作入口', async () => {
    const f = await createApplication(t, '列表边界');
    const o = await offerFor(f.applicationId);
    await reject(f.applicationId);
    const list = expectOk(await t.call('GET', '/offers')).body;
    expect(list.find((x: { id: string }) => x.id === o.id)?.application.status).toBe('REJECTED');
  });

  it('Offer 待办与列表在续期、过期和淘汰后仍逐项相符', async () => {
    const f = await createApplication(t, 'Offer跟进', 'follow-up@example.test');
    const offer = await offerFor(f.applicationId);
    const check = async (expected: boolean) => {
      const todos = expectOk(await t.call('GET', '/analytics/todos')).body;
      const rows = expectOk(await t.call('GET', '/offers?tab=due')).body as { id: string }[];
      expect(todos.offersDue).toBe(rows.length);
      expect(rows.some((row) => row.id === offer.id)).toBe(expected);
    };
    for (const [deltaHours, extendedOnce, expected] of [
      [48, false, false], [12, true, true], [-2, true, false], [-2, false, true],
    ] as const) {
      await t.prisma.offer.update({
        where: { id: offer.id },
        data: { status: 'SENT', expiresAt: new Date(Date.now() + deltaHours * 3_600_000), extendedOnce },
      });
      await check(expected);
    }
    await reject(f.applicationId);
    await check(false);
  });

  it('本月入职以北京时间月初为界，忽略未来留痕', async () => {
    const read = async () => expectOk(await t.call('GET', '/analytics/trend')).body.hiredThisMonth;
    const before = await read();
    const local = new Date(Date.now() + 8 * 3_600_000);
    const monthStart = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - 8 * 3_600_000;
    const instants = [monthStart - 1, monthStart, Date.now() + 86_400_000];
    await t.prisma.activityLog.createMany({
      data: instants.map((instant, i) => ({
        action: 'onboarding.completed', entityType: 'Application', entityId: `month-test-${i}`, createdAt: new Date(instant),
      })),
    });
    expect(await read()).toBe(before + 1);
  });

  it('阶段回退、版本冲突、重复投递保留原状态', async () => {
    const f = await createApplication(t, '流转校验');
    expectOk(
      await t.call('PATCH', `/applications/${f.applicationId}/stage`, {
        stageId: f.stages[1].id,
        expectedVersion: 0,
      }),
    );
    expect(
      (await t.call('PATCH', `/applications/${f.applicationId}/stage`, { stageId: f.stages[0].id }))
        .status,
    ).toBe(400);
    expect(
      (
        await t.call('PATCH', `/applications/${f.applicationId}/stage`, {
          stageId: f.stages[2].id,
          expectedVersion: 0,
        })
      ).status,
    ).toBe(409);
    expect(
      (await t.call('POST', '/applications', { candidateId: f.candidateId, jobId: f.jobId }))
        .status,
    ).toBe(409);
    expect(
      (await t.prisma.application.findUniqueOrThrow({ where: { id: f.applicationId } })).stageId,
    ).toBe(f.stages[1].id);
  });
  it.each(['淘汰', '拒绝 Offer', '确认入职'] as const)('%s 后取消待进行面试并释放占用时段', async (action) => {
    const days = { '淘汰': 8, '拒绝 Offer': 9, '确认入职': 10 }[action];
    const f = await createApplication(t, '释放档期', `slot-release-${days}@example.test`);
    const start = new Date(Date.now() + days * 86_400_000);
    const end = new Date(start.getTime() + 3_600_000);
    const slot = expectOk(
      await t.call('POST', '/interviewer-slots', {
        startAt: start.toISOString(),
        endAt: end.toISOString(),
      }),
    ).body;
    const iv = expectOk(
      await t.call('POST', '/interviews', {
        applicationId: f.applicationId,
        round: 1,
        scheduledAt: start.toISOString(),
        interviewerIds: ['hr-e2e'],
      }),
    ).body;
    expect((await t.prisma.interviewerSlot.findUniqueOrThrow({ where: { id: slot.id } })).bookedBy).toBe(iv.id);
    const elapsed = await t.prisma.interview.create({
      data: { applicationId: f.applicationId, round: 2, scheduledAt: new Date(Date.now() - 86_400_000) },
    });
    if (action === '淘汰') {
      await reject(f.applicationId);
    } else {
      const offer = await offerFor(f.applicationId);
      if (action === '拒绝 Offer') {
        expectOk(await t.call('POST', `/offers/${offer.id}/respond`, { decision: 'DECLINED', reason: '接受了其他机会' }));
      } else {
        const token = await linkFor(f.applicationId);
        expectOk(await t.call('POST', `/portal/${token}/offer/respond`, { decision: 'ACCEPTED' }, false));
        expectOk(await t.call('PUT', `/portal/${token}/onboarding/info`, info, false));
        expectOk(await t.call('POST', `/portal/${token}/onboarding/contract/sign`, { signerName: '释放档期' }, false));
        const ob = await t.prisma.onboarding.findUniqueOrThrow({ where: { applicationId: f.applicationId } });
        expectOk(await t.call('POST', `/onboardings/${ob.id}/complete`, {}));
      }
    }
    expect((await t.prisma.interview.findUniqueOrThrow({ where: { id: elapsed.id } })).status).toBe('COMPLETED');
    expect((await t.prisma.interview.findUniqueOrThrow({ where: { id: iv.id } })).status).toBe(
      'CANCELED',
    );
    expect(
      (await t.prisma.interviewerSlot.findUniqueOrThrow({ where: { id: slot.id } })).bookedBy,
    ).toBeNull();
  });

  it('未答复 Offer 的应聘重新激活后可重发，旧门户链接失效', async () => {
    const f = await createApplication(t, '重新招募');
    await offerFor(f.applicationId);
    const oldToken = await linkFor(f.applicationId);
    await reject(f.applicationId);
    const revived = expectOk(
      await t.call('POST', '/applications', { candidateId: f.candidateId, jobId: f.jobId }),
    );
    expect(revived.body.revived).toBe(true);
    expect((await t.call('GET', `/portal/${oldToken}`, undefined, false)).status).toBe(404);
    const replacement = await offerFor(f.applicationId);
    expect(replacement.status).toBe('SENT');
    const token = await linkFor(f.applicationId);
    expect(token).not.toBe(oldToken);
    expectOk(
      await t.call('POST', `/portal/${token}/offer/respond`, { decision: 'ACCEPTED' }, false),
    );
  });

  it('已生成入职合同的旧流程不能直接重新激活复用旧合同', async () => {
    const f = await createApplication(t, '合同保护');
    await offerFor(f.applicationId);
    const token = await linkFor(f.applicationId);
    expectOk(
      await t.call('POST', `/portal/${token}/offer/respond`, { decision: 'ACCEPTED' }, false),
    );
    await reject(f.applicationId);
    expect(
      (await t.call('POST', '/applications', { candidateId: f.candidateId, jobId: f.jobId }))
        .status,
    ).toBe(400);
    expect(
      (await t.prisma.application.findUniqueOrThrow({ where: { id: f.applicationId } })).status,
    ).toBe('REJECTED');
  });

  it('淘汰与接受 Offer 同时提交，结束后不能继续办理入职', async () => {
    const f = await createApplication(t, '并发录用');
    await offerFor(f.applicationId);
    const token = await linkFor(f.applicationId);
    const [ended, accepted] = await Promise.all([
      t.call('POST', `/applications/${f.applicationId}/reject`, { reason: '技能不符' }),
      t.call('POST', `/portal/${token}/offer/respond`, { decision: 'ACCEPTED' }, false),
    ]);
    expectOk(ended);
    expect([200, 201, 400]).toContain(accepted.status);
    expect(
      (await t.prisma.application.findUniqueOrThrow({ where: { id: f.applicationId } })).status,
    ).toBe('REJECTED');
    expect((await t.call('PUT', `/portal/${token}/onboarding/info`, info, false)).status).toBe(400);
  });

  it('淘汰与确认入职同时提交，只能有一个终态落库', async () => {
    const f = await createApplication(t, '并发入职');
    await offerFor(f.applicationId);
    const token = await linkFor(f.applicationId);
    expectOk(
      await t.call('POST', `/portal/${token}/offer/respond`, { decision: 'ACCEPTED' }, false),
    );
    expectOk(await t.call('PUT', `/portal/${token}/onboarding/info`, info, false));
    expectOk(
      await t.call(
        'POST',
        `/portal/${token}/onboarding/contract/sign`,
        { signerName: '并发入职' },
        false,
      ),
    );
    const ob = await t.prisma.onboarding.findUniqueOrThrow({
      where: { applicationId: f.applicationId },
    });
    const responses = await Promise.all([
      t.call('POST', `/applications/${f.applicationId}/reject`, { reason: '技能不符' }),
      t.call('POST', `/onboardings/${ob.id}/complete`, {}),
    ]);
    expect(responses.filter((r) => r.status >= 200 && r.status < 300)).toHaveLength(1);
    expect(responses.filter((r) => r.status === 400)).toHaveLength(1);
    const final = await t.prisma.application.findUniqueOrThrow({ where: { id: f.applicationId } });
    const completed =
      (await t.prisma.onboarding.findUniqueOrThrow({ where: { id: ob.id } })).status ===
      'COMPLETED';
    expect(completed).toBe(final.status === 'HIRED');
    expect(['REJECTED', 'HIRED']).toContain(final.status);
  });
});
