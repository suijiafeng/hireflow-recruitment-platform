import { FieldTimeOutlined, AuditOutlined } from '@ant-design/icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { OFFER_DECISION_LABEL, PERMISSIONS, type OfferDecision } from '@hireflow/shared';
import { Spin, Table } from 'antd';
import type { TableProps } from 'antd';
import dayjs from 'dayjs';
import { useEffect, useState } from 'react';
import { useCopyPortalLink } from '../../hooks/usePortalLink';
import { offersApi } from '../../api';
import { extractErrorMessage } from '../../api/client';
import { QueryErrorResult } from '../../components/QueryErrorResult';
import { RowActions } from '../../components/RowActions';
import { useSyncedTableScroll } from '../../hooks/useSyncedTableScroll';
import type { Offer } from '../../api/types';
import { DeclineEntryModal } from './DeclineEntryModal';
import { useAuthStore } from '../../stores/auth';
import { useDrawerParam, useUrlParams, useUrlState } from '../../hooks/useUrlState';
import { CandidateDetailDrawer } from '../../components/CandidateDetailDrawer';
import { pressable } from '../../utils/pressable';
import { useAppDialogs } from '../../hooks/useAppDialogs';

/** 分组顺序 = 流程顺序，待办排最上 */
const GROUPS: Array<{ key: string; label: string; dot: string; tone: string }> = [
  // 草稿只来自旧数据迁移（以前的待审批 / 已驳回）：新建的 Offer 直接发出
  { key: 'DRAFT', label: '草稿 · 待发送', dot: 'hf-dot hf-dot--on', tone: '' },
  { key: 'SENT', label: '已发送 · 待答复', dot: 'hf-dot hf-dot--alert', tone: 'hf-state--warn' },
  { key: 'EXPIRED', label: '超期未答复', dot: 'hf-dot hf-dot--err', tone: 'hf-state--err' },
  { key: 'ACCEPTED', label: '已接受', dot: 'hf-dot hf-dot--ok', tone: 'hf-state--ok' },
  { key: 'CLOSED', label: '应聘已结束', dot: 'hf-dot hf-dot--off', tone: 'hf-state--off' },
  { key: 'DECLINED', label: '已拒绝', dot: 'hf-dot hf-dot--off', tone: 'hf-state--off' },
];

export function OffersPage() {
  const { message, modal } = useAppDialogs();
  const queryClient = useQueryClient();
  const hasPermission = useAuthStore((s) => s.hasPermission);
  const [declineTarget, setDeclineTarget] = useState<Offer | null>(null);
  const [rawFilter, setFilter] = useUrlState<'all' | 'reply' | 'due'>('tab', 'all');
  /** 通知 / 待办深链接 ?focus=<offerId>：滚动到该行并高亮，不用在长列表里找 */
  const [params] = useUrlParams();
  const focusId = params.get('focus');

  const offersQuery = useQuery({ queryKey: ['offers'], queryFn: offersApi.list, retry: false });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['offers'] });
    void queryClient.invalidateQueries({ queryKey: ['onboardings'] });
    void queryClient.invalidateQueries({ queryKey: ['board'] });
  };

  const act = (fn: () => Promise<Offer>, success: string) =>
    fn()
      .then(() => {
        message.success(success);
        invalidate();
      })
      .catch((error) => message.error(extractErrorMessage(error, '操作失败')));

  const copyPortalLink = useCopyPortalLink(invalidate);
  // 旧链接 tab=approve（审批已下线）回落到全部
  const filter = rawFilter === 'reply' || rawFilter === 'due' ? rawFilter : 'all';
  const dueQuery = useQuery({ queryKey: ['offers', 'due'], queryFn: offersApi.due, enabled: filter === 'due' });
  const listQuery = filter === 'due' ? dueQuery : offersQuery;
  const canInitiate = hasPermission(PERMISSIONS.OFFER_INITIATE);
  const canViewSalary = hasPermission(PERMISSIONS.SALARY_VIEW);
  const canReadCandidate = hasPermission(PERMISSIONS.CANDIDATE_READ);
  // 发 Offer 前后都要能直接看到面评与简历，而不是去候选人库里再搜一遍
  const [candidateId, openCandidate, closeCandidate] = useDrawerParam('candidate');

  const all = offersQuery.data ?? [];
  /** 分组键：已答复的按 decision 归组，其余按状态 */
  const groupKey = (o: Offer) => o.application.status === 'REJECTED' || (o.application.status === 'WITHDRAWN' && !o.decision) ? 'CLOSED' : o.decision ?? o.status;
  const visible = filter === 'reply'
    ? all.filter((o) => o.application.status === 'ACTIVE' && o.status === 'SENT' && !o.decision)
    : listQuery.data ?? [];

  const toReply = all.filter((o) => o.application.status === 'ACTIVE' && o.status === 'SENT' && !o.decision).length;
  const expired = all.filter((o) => o.application.status === 'ACTIVE' && o.status === 'EXPIRED' && !o.decision).length;
  const accepted = all.filter((o) => o.decision === 'ACCEPTED').length;
  const answered = accepted + all.filter((o) => o.decision === 'DECLINED').length;
  const avgBase =
    all.filter((o) => o.salary).reduce((s, o) => s + (o.salary?.base ?? 0), 0) /
    Math.max(all.filter((o) => o.salary).length, 1);

  const kpis = [
    { label: '待答复', value: toReply, unit: '份' },
    { label: '超期未答复', value: expired, unit: '份' },
    { label: '已接受', value: accepted, unit: '份' },
    { label: '已答复接受率', value: answered ? `${Math.round((accepted / answered) * 100)}%` : '—', unit: '' },
    {
      label: '平均月薪',
      value: canViewSalary && avgBase ? `¥${(Math.round(avgBase / 100) * 100).toLocaleString('zh-CN')}` : '—',
      unit: '',
    },
  ];

  /** 时效 / 答复：只有紧迫与终态才着色 */
  const replyCell = (o: Offer) => {
    if (o.decision) {
      const ok = o.decision === 'ACCEPTED';
      return (
        <span className={ok ? 'hf-state--ok hf-strong' : 'hf-state--off'}>
          {OFFER_DECISION_LABEL[o.decision as OfferDecision] ?? o.decision}
          {!ok && o.decisionReason ? ` · ${o.decisionReason}` : ''}
        </span>
      );
    }
    if (o.status === 'SENT' && o.expiresAt) {
      const left = Math.max(dayjs(o.expiresAt).diff(dayjs(), 'day'), 0);
      return (
        <span className={left <= 2 ? 'hf-state--err hf-strong' : 'hf-muted'}>
          <FieldTimeOutlined /> 剩 {left} 天{o.extendedOnce ? '（已续期）' : ''}
        </span>
      );
    }
    if (o.status === 'EXPIRED') return <span className="hf-state--err">超期未答复</span>;
    if (o.status === 'DRAFT') return <span className="hf-muted">未发出</span>;
    return <span className="hf-faint">—</span>;
  };

  /**
   * 操作列：所有动作走 RowActions —— 平铺 2 个最常用的，其余收进「···」。
   * 按「同一门控条件下的动作」分组展开，每个状态判断只写一次，避免同样的条件散在各处漂移。
   */
  const actionCell = (o: Offer) => {
    if (o.application.status !== 'ACTIVE') return <span className="hf-faint">—</span>;
    const st = o.status;
    /** 已发出、还挂在候选人那边（含超期）：链接与续期都归这一组 */
    const outstanding = (st === 'SENT' || st === 'EXPIRED') && canInitiate;
    /** 代录答复仅限 SENT：服务层 applyDecision 对 EXPIRED 直接抛错，放开只会得到点了必然失败的按钮 */
    const answerable = st === 'SENT' && !o.decision;

    /** 二次确认 + 请求 + 成功提示，是这一列里唯一重复的模板，收成一个函数 */
    const ask = (title: string, content: string, run: () => Promise<Offer>, success: string) => () =>
      modal.confirm({ title, content, cancelText: '取消', onOk: () => act(run, success) });

    return (
      <RowActions
        actions={[
          ...(st === 'DRAFT' && canInitiate
            ? [
                {
                  key: 'send',
                  label: '发送',
                  hint: '发出 Offer，候选人在候选人页答复',
                  onClick: ask(
                    '发送这份 Offer？',
                    '答复期 5 个工作日；发出后卡片移到「录用」阶段。',
                    () => offersApi.send(o.id),
                    'Offer 已发出，可复制候选人页链接',
                  ),
                },
              ]
            : []),
          ...(outstanding
            ? [
                { key: 'link', label: '复制链接', hint: '复制候选人页链接发给候选人', onClick: () => void copyPortalLink(o.application.id) },
                ...(answerable
                  ? [
                      {
                        key: 'accept',
                        label: '接受',
                        hint: '代候选人录入「接受」，将自动创建入职单',
                        onClick: ask(
                          '候选人已接受 Offer？',
                          '将自动创建入职单。',
                          () => offersApi.respond(o.id, 'ACCEPTED'),
                          '已录入：接受，入职单已创建',
                        ),
                      },
                      { key: 'decline', label: '拒绝', hint: '代候选人录入「拒绝」', danger: true, onClick: () => setDeclineTarget(o) },
                    ]
                  : []),
                ...(!o.decision && !o.extendedOnce
                  ? [
                      {
                        key: 'extend',
                        label: '续期',
                        hint: '重新给予 5 个工作日答复期（仅一次）',
                        onClick: ask(
                          '续期该 Offer？',
                          '重新给予 5 个工作日答复期（仅可续期一次）。',
                          () => offersApi.extend(o.id),
                          '已续期 5 个工作日',
                        ),
                      },
                    ]
                  : []),
                {
                  key: 'relink',
                  label: '重置链接',
                  hint: '重新生成候选人页链接，旧链接立即失效（误发或疑似泄露时用）',
                  onClick: () =>
                    modal.confirm({
                      title: '重新生成候选人页链接？',
                      content: '旧链接将立即失效，请把新链接重新发给候选人。',
                      cancelText: '取消',
                      onOk: () => copyPortalLink(o.application.id, true),
                    }),
                },
              ]
            : []),
        ]}
      />
    );
  };

  // hooks 必须在任何 early return 之前：否则 403 走错误分支时 hook 数变化，整页崩溃
  const groupListRef = useSyncedTableScroll<HTMLDivElement>();
  // 深链接定位：数据到位后把目标行滚到视野中间（高亮样式见 .hf-row--deeplink）
  const offersLoaded = Boolean(listQuery.data);
  useEffect(() => {
    if (!focusId || !offersLoaded) return;
    document.getElementById(`offer-${focusId}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [focusId, offersLoaded, filter]);

  if (offersQuery.isError || listQuery.isError) {
    return (
      <div className="hf-page">
        <div className="hf-body">
          <QueryErrorResult error={offersQuery.error ?? listQuery.error} />
        </div>
      </div>
    );
  }

  /** 列宽合计，低于此宽度出现横向滚动而不是把列挤扁 */
  const OFFER_TABLE_X = 980;
  /** 首个非空分组才画表头，其余组直接接在下面，避免整页都是表头 */
  const firstGroupKey = GROUPS.find((g) => visible.some((o) => groupKey(o) === g.key))?.key;

  const offerColumns: TableProps<Offer>['columns'] = [
    {
      title: '候选人',
      key: 'candidate',
      width: 120,
      render: (_, o) =>
        canReadCandidate ? (
          <span
            className="hf-link hf-ellipsis"
            title="查看简历与面评"
            {...pressable(() => openCandidate(o.application.candidate.id))}
          >
            {o.application.candidate.name}
          </span>
        ) : (
          <span className="hf-primary hf-ellipsis">{o.application.candidate.name}</span>
        ),
    },
    {
      title: '职位',
      key: 'job',
      ellipsis: true,
      render: (_, o) => (
        <span className="u-flex-gap-10">
          <span className="hf-secondary hf-ellipsis">{o.application.job.title}</span>
          <span className="hf-faint">{o.application.job.department.name}</span>
        </span>
      ),
    },
    {
      title: '职级',
      dataIndex: 'grade',
      width: 60,
      render: (grade: string | null) => <span className="hf-secondary hf-td--num">{grade ?? '—'}</span>,
    },
    {
      title: '入职日期',
      dataIndex: 'startDate',
      width: 96,
      render: (d: string | null) => <span className="hf-secondary hf-td--num">{d ? dayjs(d).format('MM-DD') : '—'}</span>,
    },
    {
      title: '薪资',
      key: 'salary',
      width: 140,
      // 无权限直接弱化，不显示「无权查看」四字 Tag
      render: (_, o) =>
        !canViewSalary ? (
          <span className="hf-faint">••••</span>
        ) : o.salary ? (
          <span className="hf-td--num">
            <b className="hf-secondary">¥{o.salary.base.toLocaleString()}</b>
            <span className="hf-faint u-ml-4">× {12 + (o.salary.bonusMonths ?? 0)} 薪</span>
          </span>
        ) : (
          <span className="hf-faint">—</span>
        ),
    },
    {
      title: '时效 / 答复',
      key: 'reply',
      width: 180,
      ellipsis: true,
      render: (_, o) => <span className="hf-ellipsis">{replyCell(o)}</span>,
    },
    {
      title: '更新',
      dataIndex: 'updatedAt',
      width: 116,
      align: 'right',
      render: (at: string) => <span className="hf-muted hf-td--num">{dayjs(at).format('MM-DD HH:mm')}</span>,
    },
    {
      title: '操作',
      key: 'action',
      width: 168,
      align: 'right',
      fixed: 'right',
      render: (_, o) => actionCell(o),
    },
  ];

  return (
    <div className="hf-page">
      {/* 控制栏：分段筛选 + 流程说明内联（取代整块蓝底流程卡） */}
      <div className="hf-bar">
        <div className="hf-bar-left">
          <div className="hf-seg" role="radiogroup" aria-label="Offer 筛选">
            <span
              className={filter === 'all' ? 'hf-seg--on' : undefined}
              {...pressable(() => setFilter('all'), { role: 'radio', checked: filter === 'all' })}
            >
              全部
            </span>
            <span
              className={filter === 'reply' ? 'hf-seg--on' : undefined}
              {...pressable(() => setFilter('reply'), { role: 'radio', checked: filter === 'reply' })}
            >
              待答复
            </span>
            {canInitiate && (
              <span
                className={filter === 'due' ? 'hf-seg--on' : undefined}
                {...pressable(() => setFilter('due'), { role: 'radio', checked: filter === 'due' })}
              >
                待跟进
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="hf-body">
        <div className="hf-kpis">
          {kpis.map((k) => (
            <div className="hf-kpi" key={k.label}>
              <div className="hf-kpi-label">{k.label}</div>
              <div className="hf-kpi-val">
                <span className="hf-kpi-num">{k.value}</span>
                <span className="hf-kpi-unit">{k.unit}</span>
              </div>
            </div>
          ))}
        </div>

        {listQuery.isLoading ? (
          <div className="hf-state-block">
            <Spin />
          </div>
        ) : visible.length === 0 ? (
          <div className="hf-state-block">
            <div className="hf-state-icon">
              <AuditOutlined />
            </div>
            <div>
              <div className="hf-state-title">{filter === 'all' ? '还没有 Offer' : '没有符合条件的 Offer'}</div>
              <div className="hf-state-desc">
                {canInitiate
                  ? '在候选人详情里点「发送 Offer」，发出后把候选人页链接发给候选人即可。'
                  : 'HR 发出的 Offer 会显示在这里。'}
              </div>
            </div>
          </div>
        ) : (
          /* 按流程阶段分组；取代分页。
             每组一张 Table：只有首个非空组显示表头，各组横滚由 useSyncedTableScroll 串起来 */
          <div ref={groupListRef}>
            {GROUPS.map((g) => {
              const items = visible.filter((o) => groupKey(o) === g.key);
              if (items.length === 0) return null;
              const first = firstGroupKey === g.key;
              return (
                <div key={g.key}>
                  <div className="hf-group-head">
                    <span className={g.dot} />
                    <span className={`hf-group-title ${g.tone}`}>{g.label}</span>
                    <span className="hf-group-count">{items.length}</span>
                  </div>
                  <div className="hf-atable hf-atable--fit">
                    <Table<Offer>
                      columns={offerColumns}
                      dataSource={items}
                      rowKey="id"
                      pagination={false}
                      showHeader={first}
                      scroll={{ x: OFFER_TABLE_X }}
                      rowClassName={(o) =>
                        [g.key === 'DRAFT' ? 'hf-row--todo' : '', o.id === focusId ? 'hf-row--deeplink' : '']
                          .filter(Boolean)
                          .join(' ')
                      }
                      onRow={(o) => (o.id === focusId ? { id: `offer-${o.id}` } : {})}
                    />
                  </div>
                </div>
              );
            })}
            <div className="hf-panel-foot hf-panel-foot--tight">
              <span>全部 {all.length} 份 Offer</span>
              <span className="hf-faint">接受后自动生成入职单与劳动合同</span>
            </div>
          </div>
        )}
      </div>

      <DeclineEntryModal offer={declineTarget} onClose={() => setDeclineTarget(null)} onDone={invalidate} />
      <CandidateDetailDrawer candidateId={candidateId} onClose={closeCandidate} />
    </div>
  );
}
