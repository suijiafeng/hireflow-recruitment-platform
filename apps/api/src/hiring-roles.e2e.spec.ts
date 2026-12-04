import { DEFAULT_ROLE_PERMISSIONS, RoleCode } from '@hireflow/shared';
import { hashSync } from 'bcryptjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bootTestApp, expectOk, TEST_HR, type TestApp } from './test-utils/app';

/** 每个角色使用新建的内存数据库，收尾销毁后才进入下一角色，不共享招聘数据。 */
describe.each([RoleCode.ADMIN, RoleCode.HR, RoleCode.HIRING_MANAGER, RoleCode.INTERVIEWER])(
  '角色闭环：%s',
  (roleCode) => {
    let t: TestApp;
    const steps: string[] = [];
    const password = 'RoleCheck123!';
    const email = `${roleCode.toLowerCase()}@role-check.test`;
    const actorId = `actor-${roleCode}`;
    beforeAll(async () => {
      t = await bootTestApp();
      const def = DEFAULT_ROLE_PERMISSIONS[roleCode];
      let role = await t.prisma.role.findUnique({ where: { code: roleCode } });
      if (!role) {
        role = await t.prisma.role.create({
          data: { code: roleCode, name: def.name, dataScope: def.dataScope },
        });
        const permissions = await t.prisma.permission.findMany({
          where: { code: { in: def.permissions } },
        });
        await t.prisma.rolePermission.createMany({
          data: permissions.map((p) => ({ roleId: role!.id, permissionId: p.id })),
        });
      }
      await t.prisma.user.create({
        data: {
          id: actorId,
          email,
          name: `测试${def.name}`,
          passwordHash: hashSync(password, 4),
          departmentId: TEST_HR.departmentId,
          roles: { create: { roleId: role.id } },
        },
      });
    }, 60_000);
    afterAll(async () => {
      await t?.stop();
      if (process.env.HIREFLOW_AUDIT_REPORT_DIR) {
        mkdirSync(process.env.HIREFLOW_AUDIT_REPORT_DIR, { recursive: true });
        writeFileSync(
          join(process.env.HIREFLOW_AUDIT_REPORT_DIR, `${roleCode}.json`),
          JSON.stringify({ role: roleCode, steps, isolatedDatabaseDestroyed: true }, null, 2),
        );
      }
    });

    it('按原有权限从准备、面试、录用到入职交接，越权入口被拒绝', async () => {
      const full = roleCode === RoleCode.ADMIN || roleCode === RoleCode.HR;
      const actor = () => t.login(email, password);
      const owner = () => t.login();
      await actor();
      expectOk(await t.call('GET', '/auth/profile'));
      steps.push('独立账号登录，加载实际角色权限');
      if (!full) {
        expect(
          (
            await t.call('POST', '/jobs', {
              title: '越权建职位',
              departmentId: TEST_HR.departmentId,
            })
          ).status,
        ).toBe(403);
        expect((await t.call('POST', '/candidates', { name: '越权建档' })).status).toBe(403);
        steps.push('禁止创建职位和候选人');
        await owner();
      }
      const job = expectOk(
        await t.call('POST', '/jobs', {
          title: `${roleCode}独立闭环`,
          departmentId: TEST_HR.departmentId,
          headcount: 2,
        }),
      ).body;
      expect(job.stages.map((s: { kind: string }) => s.kind)).toEqual([
        'SCREENING',
        'INTERVIEW',
        'OFFER',
        'ONBOARDING',
      ]);
      const candidate = expectOk(
        await t.call('POST', '/candidates', {
          name: `${roleCode}候选人`,
          email: `${roleCode.toLowerCase()}-candidate@example.test`,
          source: '官网投递',
        }),
      ).body;
      const application = expectOk(
        await t.call('POST', '/applications', { candidateId: candidate.id, jobId: job.id }),
      ).body;
      steps.push(full ? '本角色创建职位、候选人并投递' : '管理员准备本角色职责所需数据');
      await actor();
      if (roleCode !== RoleCode.INTERVIEWER) {
        expectOk(await t.call('GET', `/jobs/${job.id}/board`));
        expectOk(
          await t.call('PATCH', `/applications/${application.id}/stage`, {
            stageId: job.stages[1].id,
            expectedVersion: 0,
          }),
        );
        steps.push('查看看板并推进阶段');
      } else {
        expect((await t.call('GET', `/jobs/${job.id}/board`)).status).toBe(403);
        expect((await t.call('GET', `/candidates/${candidate.id}`)).status).toBe(403);
        steps.push('未指派前不可读取候选人，不能查看看板');
      }
      if (!full) {
        expect(
          (
            await t.call('POST', '/interviews', {
              applicationId: application.id,
              round: 1,
              interviewerIds: [actorId],
            })
          ).status,
        ).toBe(403);
        await owner();
      }
      const iv = expectOk(
        await t.call('POST', '/interviews', {
          applicationId: application.id,
          round: 1,
          interviewerIds: [actorId],
        }),
      ).body;
      await actor();
      expectOk(await t.call('GET', `/candidates/${candidate.id}`));
      const list = expectOk(await t.call('GET', '/interviews')).body;
      expect(list.some((v: { id: string }) => v.id === iv.id)).toBe(true);
      const draft = expectOk(
        await t.call('POST', `/interviews/${iv.id}/evaluation-draft`, {
          notes: 'React 和 TypeScript 基础扎实，能够说明权限和事务设计，部署经验需要进一步核实。',
        }),
      );
      expect(draft.body.scorecard.length).toBeGreaterThan(0);
      expectOk(
        await t.call('POST', `/interviews/${iv.id}/evaluations`, {
          scorecard: [
            { dimension: '技术能力', score: 4 },
            { dimension: '沟通协作', score: 4 },
          ],
          conclusion: 'YES',
          comments: '已核对原始面试记录',
        }),
      );
      expect((await t.prisma.interview.findUniqueOrThrow({ where: { id: iv.id } })).status).toBe(
        'COMPLETED',
      );
      steps.push('被指派后查看候选人、生成面评草稿、人工提交面评');
      if (!full) {
        expect(
          (
            await t.call('POST', '/offers', {
              applicationId: application.id,
              salaryBase: 26000,
              startDate: '2099-01-01',
            })
          ).status,
        ).toBe(403);
        steps.push('不能越权发 Offer，由管理员完成录用交接');
        await owner();
      }
      const offer = expectOk(
        await t.call('POST', '/offers', {
          applicationId: application.id,
          salaryBase: 26000,
          bonusMonths: 2,
          startDate: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
        }),
      ).body;
      const token = expectOk(
        await t.call('POST', `/applications/${application.id}/portal-link`, {}),
      ).body.token;
      expect((await t.call('GET', `/portal/${token}`, undefined, false)).body.step).toBe('offer');
      expectOk(
        await t.call('POST', `/portal/${token}/offer/respond`, { decision: 'ACCEPTED' }, false),
      );
      expect(
        (await t.call('POST', `/portal/${token}/offer/respond`, { decision: 'ACCEPTED' }, false))
          .status,
      ).toBe(400);
      steps.push('候选人门户查看并接受 Offer，重复答复被拒绝');
      const ob = await t.prisma.onboarding.findUniqueOrThrow({
        where: { applicationId: application.id },
      });
      await actor();
      if (!full) {
        expect((await t.call('POST', `/onboardings/${ob.id}/complete`, {})).status).toBe(403);
        if (roleCode === RoleCode.INTERVIEWER)
          expect((await t.call('GET', '/offers')).status).toBe(403);
        else {
          const detail = expectOk(await t.call('GET', `/onboardings/${ob.id}`));
          expect(detail.body.info).toBeNull();
          expectOk(await t.call('GET', '/offers'));
        }
        steps.push('入职管理/薪资可见性遵守本角色权限');
        await owner();
      }
      expect((await t.call('POST', `/onboardings/${ob.id}/complete`, {})).status).toBe(400);
      expectOk(
        await t.call(
          'PUT',
          `/portal/${token}/onboarding/info`,
          {
            idNumber: '11010519900307888X',
            bankName: '测试银行',
            bankAccount: '6225880112345678',
            address: '测试市测试区测试路 1 号',
            emergencyContact: '测试家属',
            emergencyPhone: '13900002222',
          },
          false,
        ),
      );
      expectOk(
        await t.call(
          'POST',
          `/portal/${token}/onboarding/contract/sign`,
          { signerName: candidate.name },
          false,
        ),
      );
      await actor();
      if (roleCode === RoleCode.HIRING_MANAGER) {
        const detail = expectOk(await t.call('GET', `/onboardings/${ob.id}`));
        expect(detail.body.infoMasked).toBe(true);
        expect(detail.body.info.idNumber).not.toBe('11010519900307888X');
      }
      if (!full) await owner();
      expectOk(await t.call('POST', `/onboardings/${ob.id}/complete`, {}));
      expect(
        (await t.prisma.application.findUniqueOrThrow({ where: { id: application.id } })).status,
      ).toBe('HIRED');
      expect((await t.call('GET', `/portal/${token}`, undefined, false)).body.step).toBe('hired');
      expect((await t.call('POST', `/onboardings/${ob.id}/complete`, {})).status).toBe(400);
      expect(
        (await t.prisma.contract.findUniqueOrThrow({ where: { onboardingId: ob.id } })).signStatus,
      ).toBe('SIGNED');
      expect((await t.prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).decision).toBe(
        'ACCEPTED',
      );
      steps.push(
        full ? '本角色确认入职，界面/实体状态完成闭环' : '管理员确认入职，受限角色完成职责交接',
      );
      await actor();
      if (roleCode !== RoleCode.ADMIN) {
        expect((await t.call('GET', '/roles')).status).toBe(403);
        steps.push('无系统配置权限不能读取角色配置');
      } else expectOk(await t.call('GET', '/roles'));
    }, 60_000);
  },
);
