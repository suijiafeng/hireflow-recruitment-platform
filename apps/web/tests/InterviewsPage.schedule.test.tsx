import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PERMISSIONS } from '@hireflow/shared';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App, ConfigProvider } from 'antd';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { interviewsApi } from '../src/api';
import type { Interview } from '../src/api/types';
import { InterviewsPage } from '../src/pages/interviews/InterviewsPage';
import { useAuthStore } from '../src/stores/auth';

vi.mock('../src/components/CandidateDetailDrawer', () => ({ CandidateDetailDrawer: () => null }));

vi.mock('../src/api', () => ({
  interviewsApi: {
    list: vi.fn(),
    mySlots: vi.fn(),
    schedule: vi.fn(),
    selfScheduleLink: vi.fn(),
    addSlot: vi.fn(),
    removeSlot: vi.fn(),
  },
}));

const pending: Interview = {
  id: 'iv-pending',
  round: 1,
  scheduledAt: null,
  durationMins: 60,
  meetingUrl: null,
  status: 'SCHEDULED',
  interviewers: [{ user: { id: 'u2', name: '钱文' } }],
  evaluations: [],
  application: {
    id: 'app-1',
    candidate: { id: 'c1', name: '龚浩然' },
    job: { id: 'j1', title: '解决方案架构师' },
    stage: { name: '一面' },
  },
};

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '/interviews', element: <InterviewsPage /> }], {
    initialEntries: ['/interviews?tab=pending'],
  });
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <App>
        <QueryClientProvider client={client}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </App>
    </ConfigProvider>,
  );
  return userEvent.setup();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(interviewsApi.list).mockResolvedValue([pending]);
  vi.mocked(interviewsApi.mySlots).mockResolvedValue([]);
  useAuthStore.setState({
    user: {
      id: 'hr',
      email: 'hr@hireflow.local',
      name: '何欣',
      roles: ['HR'],
      department: null,
      permissions: [PERMISSIONS.INTERVIEW_SCHEDULE, PERMISSIONS.EVALUATION_SUBMIT, PERMISSIONS.EVALUATION_READ],
    },
  });
});

afterEach(cleanup);

describe('待安排面试', () => {
  it('已取消且未定时间的面试仅在全部列表展示，并隐藏安排和选时动作', async () => {
    vi.mocked(interviewsApi.list).mockResolvedValue([pending, {
      ...pending, id: 'iv-canceled', status: 'CANCELED',
      application: { ...pending.application!, candidate: { id: 'ended', name: '结束候选人' } },
    }]);
    const user = setup();
    await screen.findByText('龚浩然');
    expect(screen.queryByText('结束候选人')).toBeNull();
    await user.click(screen.getByText('全部', { exact: true }));
    const row = (await screen.findByText('结束候选人')).closest('tr')!;
    expect(within(row).getByText('已取消')).toBeTruthy();
    expect(within(row).queryByRole('button', { name: '安排' })).toBeNull();
    expect(within(row).queryByRole('button', { name: '选时' })).toBeNull();
  });

  it('点击「安排」打开填写时间的弹窗', async () => {
    const user = setup();
    expect(await screen.findByText('龚浩然')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '安排' }));
    expect(await screen.findByRole('dialog', { name: '填写面试时间' })).toBeTruthy();
    expect(screen.getByLabelText('面试时间')).toBeTruthy();
  });
});
