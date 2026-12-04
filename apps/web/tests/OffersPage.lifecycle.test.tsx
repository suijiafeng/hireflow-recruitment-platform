import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PERMISSIONS } from '@hireflow/shared';
import { cleanup, render, screen } from '@testing-library/react';
import { App, ConfigProvider } from 'antd';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { offersApi } from '../src/api';
import type { Offer } from '../src/api/types';
import { OffersPage } from '../src/pages/offers/OffersPage';
import { useAuthStore } from '../src/stores/auth';

vi.mock('../src/api', () => ({ offersApi: { list: vi.fn(), due: vi.fn(), send: vi.fn(), extend: vi.fn() } }));
vi.mock('../src/hooks/usePortalLink', () => ({ useCopyPortalLink: () => vi.fn() }));
vi.mock('../src/components/CandidateDetailDrawer', () => ({ CandidateDetailDrawer: () => null }));
const ended = {
  id: 'offer',
  status: 'SENT',
  decision: null,
  salary: null,
  expiresAt: '2099-12-01T00:00:00Z',
  application: {
    id: 'app',
    status: 'REJECTED',
    candidate: { id: 'candidate', name: '结束候选人', tags: [] },
    job: { id: 'job', title: '测试职位', department: { name: '技术部' } },
  },
} as Offer;
function setup(entry: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '/offers', element: <OffersPage /> }], {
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
  vi.mocked(offersApi.list).mockResolvedValue([ended]);
  useAuthStore.setState({
    user: {
      id: 'hr',
      name: 'HR',
      email: 'hr@example.test',
      department: null,
      roles: ['HR'],
      permissions: [PERMISSIONS.OFFER_INITIATE],
    },
  });
});
afterEach(cleanup);
it('已结束应聘不计入待答复列表', async () => {
  setup('/offers?tab=reply');
  expect(await screen.findByText('没有符合条件的 Offer')).toBeTruthy();
  expect(screen.queryByText('结束候选人')).toBeNull();
});
it('旧 Offer 归入结束记录，不再给续期或复制链接入口', async () => {
  setup('/offers');
  expect(await screen.findByText('应聘已结束')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '续期' })).toBeNull();
  expect(screen.queryByRole('button', { name: '复制链接' })).toBeNull();
});

it('大盘的跟进链接只展示待跟进接口返回的记录', async () => {
  const active = {
    ...ended, id: 'draft', status: 'DRAFT' as Offer['status'],
    application: { ...ended.application, status: 'ACTIVE' as Offer['application']['status'],
      candidate: { ...ended.application.candidate, name: '待发送候选人' } },
  };
  vi.mocked(offersApi.list).mockResolvedValue([ended, active]);
  vi.mocked(offersApi.due).mockResolvedValue([active]);
  setup('/offers?tab=due');
  expect(await screen.findByText('待发送候选人')).toBeTruthy();
  expect(screen.queryByText('结束候选人')).toBeNull();
});
