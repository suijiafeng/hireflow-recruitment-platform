import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PERMISSIONS } from '@hireflow/shared';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { App, ConfigProvider } from 'antd';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { onboardingApi } from '../src/api';
import type { Onboarding } from '../src/api/types';
import { OnboardingPage } from '../src/pages/onboarding/OnboardingPage';
import { useAuthStore } from '../src/stores/auth';

vi.mock('../src/api', () => ({
  onboardingApi: { list: vi.fn(), get: vi.fn(), complete: vi.fn() },
}));
vi.mock('../src/hooks/usePortalLink', () => ({ useCopyPortalLink: () => vi.fn() }));
const ended = {
  id: 'ended',
  status: 'IN_PROGRESS',
  info: {},
  infoSubmittedAt: '2026-12-01T00:00:00Z',
  contract: { id: 'contract', signStatus: 'SIGNED', variables: {}, templateName: '合同' },
  application: {
    id: 'application',
    status: 'REJECTED',
    candidate: { id: 'candidate', name: '结束候选人' },
    job: { id: 'job', title: '测试职位', department: { name: '技术部' } },
  },
} as Onboarding;
function setup(entry: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '/onboarding', element: <OnboardingPage /> }], {
    initialEntries: [entry],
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
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(onboardingApi.list).mockResolvedValue([ended]);
  vi.mocked(onboardingApi.get).mockResolvedValue(ended);
  useAuthStore.setState({
    user: {
      id: 'hr',
      name: 'HR',
      email: 'hr@example.test',
      department: null,
      roles: ['HR'],
      permissions: [PERMISSIONS.ONBOARDING_MANAGE],
    },
  });
});
afterEach(cleanup);
it('淘汰后资料虽齐全，也不再进入待确认列表', async () => {
  setup('/onboarding?tab=ready');
  expect(await screen.findByText('没有符合条件的入职')).toBeTruthy();
  expect(screen.queryByText('结束候选人')).toBeNull();
});
it('结束记录可查询，不能确认入职或复制操作链接', async () => {
  setup('/onboarding?tab=closed');
  expect(await screen.findByText('结束候选人')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '查看详情' }));
  expect(await screen.findByText('入职办理')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '确认入职' })).toBeNull();
  expect(screen.queryByText('复制候选人页链接')).toBeNull();
  expect(onboardingApi.complete).not.toHaveBeenCalled();
});
