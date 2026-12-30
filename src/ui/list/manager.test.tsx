import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Settings } from '../../core/domain/types';

const defaultSettings: Settings = {
  appKey: 'key',
  appToken: 'token',
  defaultBoardId: 'board-1',
  defaultBoardName: 'Quadro',
  defaultListId: 'list-1',
  defaultListName: 'Lista',
  activatedOrigins: [],
  allSites: false,
  autoSeiHosts: false,
  theme: 'light',
  compact: true,
  notificationsEnabled: false,
  autoRefreshMinutes: 0,
};

vi.mock('../../core/storage/settings', () => ({
  getSettings: async () => defaultSettings,
  watchSettings: () => () => undefined,
}));

vi.mock('../../core/storage/sync-tick', () => ({
  watchSyncChanges: () => () => undefined,
}));

vi.mock('../../core/messaging/client', () => ({
  callRpc: vi.fn(async () => []),
}));

vi.mock('./store', async () => {
  const actual = await vi.importActual<typeof import('./store')>('./store');
  return {
    ...actual,
    loadList: vi.fn(async () => undefined),
  };
});

import { ListManager } from './manager';

function buildProcessTable(count: number): HTMLTableElement {
  const table = document.createElement('table');
  table.id = 'tblProcessosRecebidos';
  const tbody = document.createElement('tbody');
  for (let i = 1; i <= count; i += 1) {
    const tr = document.createElement('tr');
    tr.className = i % 2 === 0 ? 'infraTrEscura' : 'infraTrClara';
    const td = document.createElement('td');
    const a = document.createElement('a');
    const padded = String(i).padStart(6, '0');
    a.className = 'processoVisualizado';
    a.href = `http://sei.test/sei/controlador.php?acao=procedimento_trabalhar&id_procedimento=${i}`;
    a.textContent = `11111.${padded}/2026-11`;
    td.appendChild(a);
    tr.appendChild(td);
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  document.body.appendChild(table);
  return table;
}

describe('ListManager chunked mounting', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  it('monta 40 linhas imediatamente e o restante em lotes sem travar', async () => {
    vi.useFakeTimers();
    const originalRic = window.requestIdleCallback;
    const originalCic = window.cancelIdleCallback;
    Object.defineProperty(window, 'requestIdleCallback', { value: undefined, configurable: true });
    Object.defineProperty(window, 'cancelIdleCallback', { value: undefined, configurable: true });

    try {
      buildProcessTable(75);
      const manager = new ListManager();
      await manager.start();

      expect(document.querySelectorAll('tr[data-sei-flow-card-row]')).toHaveLength(40);

      await vi.advanceTimersByTimeAsync(20);
      expect(document.querySelectorAll('tr[data-sei-flow-card-row]')).toHaveLength(65);

      await vi.advanceTimersByTimeAsync(20);
      expect(document.querySelectorAll('tr[data-sei-flow-card-row]')).toHaveLength(75);

      manager.destroy();
      expect(document.querySelectorAll('tr[data-sei-flow-card-row]')).toHaveLength(0);
    } finally {
      Object.defineProperty(window, 'requestIdleCallback', { value: originalRic, configurable: true });
      Object.defineProperty(window, 'cancelIdleCallback', { value: originalCic, configurable: true });
    }
  });

  it('cancela lotes pendentes ao chamar destroy()', async () => {
    vi.useFakeTimers();
    const originalRic = window.requestIdleCallback;
    const originalCic = window.cancelIdleCallback;
    Object.defineProperty(window, 'requestIdleCallback', { value: undefined, configurable: true });
    Object.defineProperty(window, 'cancelIdleCallback', { value: undefined, configurable: true });

    try {
      buildProcessTable(75);
      const manager = new ListManager();
      await manager.start();
      expect(document.querySelectorAll('tr[data-sei-flow-card-row]')).toHaveLength(40);

      manager.destroy();
      await vi.advanceTimersByTimeAsync(200);
      expect(document.querySelectorAll('tr[data-sei-flow-card-row]')).toHaveLength(0);
    } finally {
      Object.defineProperty(window, 'requestIdleCallback', { value: originalRic, configurable: true });
      Object.defineProperty(window, 'cancelIdleCallback', { value: originalCic, configurable: true });
    }
  });
});
