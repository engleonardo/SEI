import type { Root } from 'react-dom/client';
import { browser } from 'wxt/browser';
import type { SeiProcessRow } from '../../core/domain/types';
import { normalizeProcessNumber } from '../../core/domain/process';
import {
  findCommandBar,
  findProcessRows,
  findProcessTable,
  isRowChecked,
  parseRowMetadata,
  parseTooltip,
} from '../../core/sei/rows';
import { getSettings, watchSettings } from '../../core/storage/settings';
import { watchSyncChanges } from '../../core/storage/sync-tick';
import { callRpc } from '../../core/messaging/client';
import { createShadowHost, mountReact } from '../shadow';
import { effectiveTheme, getThemePreference, setThemePreference } from '../theme';
import { matchesProcess } from '../filters';
import { ListToolbar } from './ListToolbar';
import { ProcessRowCards } from './ProcessRowCards';
import { RowAction } from './RowAction';
import { EMPTY_CARDS, listStore, loadList, setPageProcesses, setRowCounts } from './store';

const FOCUS_COOLDOWN_MS = 15_000;
const IMMEDIATE_ROW_BATCH = 40;
const IDLE_ROW_CHUNK = 25;

interface RowEntry {
  row: HTMLTableRowElement;
  anchor: HTMLAnchorElement;
  processNumber: string;
  specification: string;
  processType: string;
  url: string;
  highlight: boolean;
  actionHost: HTMLDivElement;
  actionRoot: Root;
  cardRow: HTMLTableRowElement;
  cardContainer: HTMLDivElement;
  cardRoot: Root | null;
  spacerRow: HTMLTableRowElement;
}

interface CellStyleSnapshot {
  borderTop: string;
  borderRight: string;
  borderBottom: string;
  borderLeft: string;
  borderTopLeftRadius: string;
  borderTopRightRadius: string;
  borderBottomLeftRadius: string;
  borderBottomRightRadius: string;
  backgroundColor: string;
  overflow: string;
}

function isHighlighted(row: HTMLTableRowElement, anchor: HTMLAnchorElement): boolean {
  return (
    anchor.classList.contains('processoNaoVisualizado') ||
    row.classList.contains('infraTrNaoVisualizada') ||
    row.classList.contains('processoNaoVisualizado')
  );
}

function findActionCell(row: HTMLTableRowElement, anchor: HTMLAnchorElement): HTMLTableCellElement | null {
  const processCell = anchor.closest('td');
  const cells = Array.from(row.cells);
  const processIndex = processCell ? cells.indexOf(processCell) : cells.length;
  const tagCell = cells
    .slice(0, Math.max(0, processIndex))
    .find((cell) => Boolean(cell.querySelector('img, .infraIcone, [class*="marcador"], [class*="tag"]')));
  return tagCell ?? processCell ?? cells[cells.length - 1] ?? null;
}

function collectRows(): SeiProcessRow[] {
  const result: SeiProcessRow[] = [];
  for (const row of findProcessRows(document)) {
    const anchor = row.querySelector<HTMLAnchorElement>(
      'a[class^="processo"], a[href*="acao=procedimento_trabalhar"]',
    );
    if (!anchor) continue;
    const processNumber =
      normalizeProcessNumber(anchor.textContent) ?? normalizeProcessNumber(row.textContent);
    if (!processNumber) continue;
    const tooltip = parseTooltip(anchor.getAttribute('onmouseover') ?? row.getAttribute('onmouseover'));
    const metadata = parseRowMetadata(row, anchor);
    let origin = '';
    try {
      const url = new URL(anchor.href);
      if (url.protocol === 'http:' || url.protocol === 'https:') origin = url.origin;
    } catch {
      origin = '';
    }
    result.push({
      row,
      anchor,
      processNumber,
      specification: tooltip.specification,
      processType: tooltip.processType,
      url: anchor.href,
      origin,
      highlight: isHighlighted(row, anchor),
      assignee: metadata.assignee || undefined,
      markers: metadata.markers.length > 0 ? metadata.markers : undefined,
    });
  }
  return result;
}

export class ListManager {
  private entries = new Map<HTMLTableRowElement, RowEntry>();
  private entryByCardRow = new Map<HTMLTableRowElement, RowEntry>();
  private toolbarRoot: Root | null = null;
  private toolbarHost: HTMLDivElement | null = null;
  private observer: MutationObserver | null = null;
  private cardObserver: IntersectionObserver | null = null;
  private keyHandler: ((event: KeyboardEvent) => void) | null = null;
  private onCheckboxChange: ((event: Event) => void) | null = null;
  private unsubscribe: (() => void) | null = null;
  private unwatchSettings: (() => void) | null = null;
  private unwatchSync: (() => void) | null = null;
  private onFocusRefresh: (() => void) | null = null;
  private timer: number | null = null;
  private syncTimer: number | null = null;
  private focusTimer: number | null = null;
  private refreshTimer: number | null = null;
  private catalogTimer: number | null = null;
  private pendingRowQueue: SeiProcessRow[] = [];
  private chunkHandle: { kind: 'idle' | 'timeout'; id: number } | null = null;
  private catalogSignature = '';
  private catalogPendingSignature = '';
  /** Processos cuja novidade atual já foi vista (em qualquer navegador). */
  private acknowledged = new Set<string>();
  private unwatchProcesses: (() => void) | null = null;
  private mediaQuery: MediaQueryList | null = null;
  private onMediaChange: (() => void) | null = null;
  private destroyed = false;
  private theme: 'light' | 'dark' = 'light';
  private table: HTMLTableElement | null = null;
  private originalTableStyle: { borderCollapse: string; borderSpacing: string } | null = null;
  private originalCellStyles = new WeakMap<HTMLTableCellElement, CellStyleSnapshot>();
  private originalRowBackgrounds = new WeakMap<HTMLTableRowElement, string>();

  async start(): Promise<void> {
    const settings = await getSettings();
    if (this.destroyed) return;
    setThemePreference(settings.theme);
    this.theme = effectiveTheme();

    this.mountToolbar();
    this.prepareTable();
    this.unsubscribe = listStore.subscribe(() => this.scheduleSync());
    this.watchAcknowledged();
    void this.loadAcknowledged();
    this.unwatchSettings = watchSettings((next) => {
      setThemePreference(next.theme);
      const theme = effectiveTheme();
      if (theme === this.theme) return;
      this.theme = theme;
      for (const entry of this.entries.values()) this.restoreCardShell(entry);
      this.scheduleSync();
    });
    this.watchMediaTheme();
    this.unwatchSync = watchSyncChanges(() => {
      if (this.destroyed || document.visibilityState !== 'visible') return;
      if (this.syncTimer) window.clearTimeout(this.syncTimer);
      this.syncTimer = window.setTimeout(() => {
        this.syncTimer = null;
        void loadList();
      }, 400);
    });
    this.onFocusRefresh = () => {
      if (this.destroyed || document.visibilityState !== 'visible') return;
      const last = listStore.get().lastUpdated ?? 0;
      if (Date.now() - last < FOCUS_COOLDOWN_MS) return;
      if (this.focusTimer) window.clearTimeout(this.focusTimer);
      this.focusTimer = window.setTimeout(() => {
        this.focusTimer = null;
        const latest = listStore.get().lastUpdated ?? 0;
        if (Date.now() - latest < FOCUS_COOLDOWN_MS) return;
        void loadList();
      }, 500);
    };
    window.addEventListener('focus', this.onFocusRefresh);
    document.addEventListener('visibilitychange', this.onFocusRefresh);
    this.observer = new MutationObserver((records) => {
      const hasExternal = records.some((record) => {
        for (const node of record.addedNodes) {
          if (!this.isOwnNode(node)) return true;
        }
        for (const node of record.removedNodes) {
          if (!this.isOwnNode(node)) return true;
        }
        return false;
      });
      if (hasExternal) this.scheduleReconcile();
    });
    this.observer.observe(document.body, { childList: true, subtree: true });

    if (typeof IntersectionObserver !== 'undefined') {
      this.cardObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) this.mountCardsForRow(entry.target as HTMLTableRowElement);
          }
        },
        { rootMargin: '300px' },
      );
    }

    this.keyHandler = (event: KeyboardEvent) => {
      const target = event.composedPath()[0];
      const editable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable);
      if (editable) return;
      const isShortcut =
        event.key === '/' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k');
      if (!isShortcut) return;
      const input = this.toolbarHost?.shadowRoot?.querySelector<HTMLInputElement>('input');
      if (!input) return;
      event.preventDefault();
      input.focus();
    };
    document.addEventListener('keydown', this.keyHandler);

    this.onCheckboxChange = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || target.type !== 'checkbox') return;
      if (target.closest('[data-sei-flow]')) return;
      this.publishPageProcesses(collectRows());
    };
    document.addEventListener('change', this.onCheckboxChange);

    this.reconcile();
    void loadList();

    if (settings.autoRefreshMinutes > 0) {
      this.refreshTimer = window.setInterval(
        () => void loadList(),
        settings.autoRefreshMinutes * 60_000,
      );
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    this.observer?.disconnect();
    this.cardObserver?.disconnect();
    if (this.keyHandler) document.removeEventListener('keydown', this.keyHandler);
    if (this.onCheckboxChange) document.removeEventListener('change', this.onCheckboxChange);
    this.unsubscribe?.();
    this.unwatchSettings?.();
    this.unwatchSync?.();
    this.unwatchProcesses?.();
    if (this.onFocusRefresh) {
      window.removeEventListener('focus', this.onFocusRefresh);
      document.removeEventListener('visibilitychange', this.onFocusRefresh);
    }
    if (this.mediaQuery && this.onMediaChange) {
      if (typeof this.mediaQuery.removeEventListener === 'function') {
        this.mediaQuery.removeEventListener('change', this.onMediaChange);
      } else {
        this.mediaQuery.removeListener?.(this.onMediaChange);
      }
    }
    if (this.timer) window.clearTimeout(this.timer);
    if (this.syncTimer) window.clearTimeout(this.syncTimer);
    if (this.focusTimer) window.clearTimeout(this.focusTimer);
    if (this.catalogTimer) window.clearTimeout(this.catalogTimer);
    if (this.refreshTimer) window.clearInterval(this.refreshTimer);
    this.cancelRowChunks();

    for (const entry of this.entries.values()) {
      entry.actionRoot.unmount();
      entry.cardRoot?.unmount();
      entry.actionHost.remove();
      entry.cardRow.remove();
      entry.spacerRow.remove();
      this.restoreCardShell(entry);
      this.restoreRow(entry.row);
      delete entry.row.dataset.seiFlowFilterHidden;
      delete entry.row.dataset.seiFlowOriginalDisplay;
    }
    this.entries.clear();
    this.entryByCardRow.clear();
    this.restoreTable();

    this.toolbarRoot?.unmount();
    this.toolbarHost?.remove();
  }

  private watchAcknowledged(): void {
    const onChanged = browser.storage?.onChanged;
    if (!onChanged) return;
    const listener = (
      changes: Record<string, unknown>,
      areaName: string,
    ) => {
      if (areaName !== 'local') return;
      if (Object.keys(changes).some((key) => key.startsWith('sei-flow:processes:'))) {
        void this.loadAcknowledged();
      }
    };
    onChanged.addListener(listener);
    this.unwatchProcesses = () => onChanged.removeListener(listener);
  }

  private async loadAcknowledged(): Promise<void> {
    if (this.destroyed) return;
    try {
      const records = await callRpc('processes:list', undefined);
      const next = new Set(
        records
          .filter((record) => record.unread && record.acknowledged)
          .map((record) => record.number),
      );
      const changed =
        next.size !== this.acknowledged.size ||
        Array.from(next).some((number) => !this.acknowledged.has(number));
      if (!changed) return;
      this.acknowledged = next;
      this.scheduleReconcile();
    } catch {
      // Sem o catálogo a lista continua usando o destaque do próprio SEI.
    }
  }

  /** Destaque pintado pela extensão: some quando o processo já foi visto. */
  private paintedHighlight(processNumber: string, sourceHighlight: boolean): boolean {
    return sourceHighlight && !this.acknowledged.has(processNumber);
  }

  private publishPageProcesses(infos: SeiProcessRow[]): void {
    setPageProcesses(
      infos.map((info) => ({
        number: info.processNumber,
        specification: info.specification,
        processType: info.processType,
        url: info.url,
        origin: info.origin,
        unread: this.paintedHighlight(info.processNumber, info.highlight),
        assignee: info.assignee,
        markers: info.markers,
        checked: isRowChecked(info.row),
      })),
    );
  }

  private watchMediaTheme(): void {
    if (typeof window.matchMedia !== 'function') return;
    this.mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    this.onMediaChange = () => {
      if (getThemePreference() !== 'auto') return;
      const theme = effectiveTheme();
      if (theme === this.theme) return;
      this.theme = theme;
      for (const entry of this.entries.values()) this.restoreCardShell(entry);
      this.scheduleSync();
    };
    if (typeof this.mediaQuery.addEventListener === 'function') {
      this.mediaQuery.addEventListener('change', this.onMediaChange);
    } else {
      this.mediaQuery.addListener?.(this.onMediaChange);
    }
  }

  private scheduleReconcile(): void {
    if (this.destroyed) return;
    if (this.timer) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = null;
      this.reconcile();
    }, 200);
  }

  private scheduleSync(): void {
    if (this.destroyed) return;
    this.scheduleReconcile();
  }

  private prepareTable(): void {
    const table = findProcessTable(document);
    if (!table || table === this.table) return;
    this.table = table;
    this.originalTableStyle = {
      borderCollapse: table.style.borderCollapse,
      borderSpacing: table.style.borderSpacing,
    };
    table.style.borderCollapse = 'separate';
    table.style.borderSpacing = '0';
  }

  private restoreTable(): void {
    if (this.table && this.originalTableStyle) {
      this.table.style.borderCollapse = this.originalTableStyle.borderCollapse;
      this.table.style.borderSpacing = this.originalTableStyle.borderSpacing;
    }
    this.table = null;
    this.originalTableStyle = null;
  }

  private cardColors() {
    return this.theme === 'dark'
      ? { border: '#3a3f47', header: '#2a2e35', body: '#1c1f24', danger: '#ff8a80', dangerBg: '#3b2323' }
      : { border: '#d9e2ec', header: '#f1f5f9', body: '#ffffff', danger: '#c0392b', dangerBg: '#fff1f1' };
  }

  private snapshotCell(cell: HTMLTableCellElement): void {
    if (this.originalCellStyles.has(cell)) return;
    this.originalCellStyles.set(cell, {
      borderTop: cell.style.borderTop,
      borderRight: cell.style.borderRight,
      borderBottom: cell.style.borderBottom,
      borderLeft: cell.style.borderLeft,
      borderTopLeftRadius: cell.style.borderTopLeftRadius,
      borderTopRightRadius: cell.style.borderTopRightRadius,
      borderBottomLeftRadius: cell.style.borderBottomLeftRadius,
      borderBottomRightRadius: cell.style.borderBottomRightRadius,
      backgroundColor: cell.style.backgroundColor,
      overflow: cell.style.overflow,
    });
  }

  private restoreCell(cell: HTMLTableCellElement): void {
    const original = this.originalCellStyles.get(cell);
    if (!original) return;
    cell.style.borderTop = original.borderTop;
    cell.style.borderRight = original.borderRight;
    cell.style.borderBottom = original.borderBottom;
    cell.style.borderLeft = original.borderLeft;
    cell.style.borderTopLeftRadius = original.borderTopLeftRadius;
    cell.style.borderTopRightRadius = original.borderTopRightRadius;
    cell.style.borderBottomLeftRadius = original.borderBottomLeftRadius;
    cell.style.borderBottomRightRadius = original.borderBottomRightRadius;
    cell.style.backgroundColor = original.backgroundColor;
    cell.style.overflow = original.overflow;
    this.originalCellStyles.delete(cell);
  }

  private applyCardShell(entry: RowEntry, hasCards: boolean, highlight: boolean): void {
    const colors = this.cardColors();
    const border = highlight ? colors.danger : colors.border;
    const cells = Array.from(entry.row.cells);
    const dark = this.theme === 'dark';

    if (dark) {
      // No tema escuro, a linha do SEI não é alterada: só o cartão injetado fica escuro.
      for (const cell of cells) this.restoreCell(cell);
      const originalBackground = this.originalRowBackgrounds.get(entry.row);
      if (originalBackground !== undefined) {
        entry.row.style.backgroundColor = originalBackground;
        this.originalRowBackgrounds.delete(entry.row);
      }
    } else {
      const header = highlight ? colors.dangerBg : colors.header;
      if (!this.originalRowBackgrounds.has(entry.row)) {
        this.originalRowBackgrounds.set(entry.row, entry.row.style.backgroundColor);
      }
      entry.row.style.backgroundColor = 'transparent';

      cells.forEach((cell, index) => {
        this.snapshotCell(cell);
        const first = index === 0;
        const last = index === cells.length - 1;
        cell.style.borderTop = `1px solid ${border}`;
        cell.style.borderLeft = first ? `1px solid ${border}` : '0';
        cell.style.borderRight = last ? `1px solid ${border}` : '0';
        cell.style.borderBottom = hasCards ? '0' : `1px solid ${border}`;
        cell.style.borderTopLeftRadius = first ? '14px' : '0';
        cell.style.borderTopRightRadius = last ? '14px' : '0';
        cell.style.borderBottomLeftRadius = !hasCards && first ? '14px' : '0';
        cell.style.borderBottomRightRadius = !hasCards && last ? '14px' : '0';
        cell.style.backgroundColor = header;
      });
    }

    const cardCell = entry.cardRow.cells[0];
    if (cardCell) {
      if (dark) {
        // Só o cartão em si fica escuro; a faixa da tabela ao redor permanece do SEI.
        this.restoreCell(cardCell);
      } else {
        this.snapshotCell(cardCell);
        cardCell.style.borderTop = `1px solid ${border}`;
        cardCell.style.borderLeft = `1px solid ${border}`;
        cardCell.style.borderRight = `1px solid ${border}`;
        cardCell.style.borderBottom = `1px solid ${border}`;
        cardCell.style.borderBottomLeftRadius = '14px';
        cardCell.style.borderBottomRightRadius = '14px';
        cardCell.style.backgroundColor = colors.body;
        cardCell.style.overflow = 'hidden';
      }
    }
  }

  private restoreCardShell(entry: RowEntry): void {
    for (const cell of Array.from(entry.row.cells)) this.restoreCell(cell);
    const cardCell = entry.cardRow.cells[0];
    if (cardCell) this.restoreCell(cardCell);
    const originalBackground = this.originalRowBackgrounds.get(entry.row);
    if (originalBackground !== undefined) {
      entry.row.style.backgroundColor = originalBackground;
      this.originalRowBackgrounds.delete(entry.row);
    }
  }

  private mountToolbar(): void {
    const { host, container } = createShadowHost();
    host.style.display = 'block';
    host.style.margin = '4px 0';
    host.style.position = 'sticky';
    host.style.top = '0';
    host.style.zIndex = '50';

    const commandBar = findCommandBar(document);
    const table = findProcessTable(document);
    if (commandBar?.parentElement) {
      commandBar.insertAdjacentElement('afterend', host);
    } else if (table?.parentElement) {
      table.parentElement.insertBefore(host, table);
    } else {
      document.body.insertBefore(host, document.body.firstChild);
    }

    this.toolbarHost = host;
    this.toolbarRoot = mountReact(container, <ListToolbar />);
  }

  private isOwnNode(node: Node): boolean {
    return (
      node instanceof HTMLElement &&
      (node.hasAttribute('data-sei-flow') ||
        node.hasAttribute('data-sei-flow-card-row') ||
        node.hasAttribute('data-sei-flow-spacer'))
    );
  }

  private cancelRowChunks(): void {
    this.pendingRowQueue = [];
    if (!this.chunkHandle) return;
    if (this.chunkHandle.kind === 'idle' && typeof window.cancelIdleCallback === 'function') {
      window.cancelIdleCallback(this.chunkHandle.id);
    } else {
      window.clearTimeout(this.chunkHandle.id);
    }
    this.chunkHandle = null;
  }

  private scheduleNextRowChunk(): void {
    if (this.destroyed || this.chunkHandle || this.pendingRowQueue.length === 0) return;
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback((deadline) => this.processRowChunk(deadline), {
        timeout: 120,
      });
      this.chunkHandle = { kind: 'idle', id };
      return;
    }
    const id = window.setTimeout(() => this.processRowChunk(), 16);
    this.chunkHandle = { kind: 'timeout', id };
  }

  private processRowChunk(deadline?: IdleDeadline): void {
    this.chunkHandle = null;
    if (this.destroyed) return;
    let processed = 0;
    while (this.pendingRowQueue.length > 0 && processed < IDLE_ROW_CHUNK) {
      if (processed >= 1 && deadline && deadline.timeRemaining() < 4) break;
      const info = this.pendingRowQueue.shift();
      if (!info || !info.row.isConnected) continue;
      this.ensureRow(info);
      processed += 1;
    }
    if (processed > 0 || this.pendingRowQueue.length === 0) {
      this.sync();
    }
    if (this.pendingRowQueue.length > 0) {
      this.scheduleNextRowChunk();
    }
  }

  private reconcile(): void {
    if (this.destroyed) return;
    this.cancelRowChunks();

    // Navegação AJAX do SEI pode substituir a barra/tabela sem trocar a URL.
    if (this.toolbarHost && !this.toolbarHost.isConnected) {
      this.toolbarRoot?.unmount();
      this.toolbarRoot = null;
      this.toolbarHost.remove();
      this.toolbarHost = null;
      this.mountToolbar();
    }
    if (this.table && !this.table.isConnected) {
      this.restoreTable();
      this.prepareTable();
    }

    const infos = collectRows();
    const connected = new Set<HTMLTableRowElement>();
    this.queueProcessCatalog(infos);
    this.publishPageProcesses(infos);

    const pendingNew: SeiProcessRow[] = [];
    for (const info of infos) {
      connected.add(info.row);
      if (this.entries.has(info.row)) {
        this.ensureRow(info);
      } else {
        pendingNew.push(info);
      }
    }

    for (const [row, entry] of Array.from(this.entries.entries())) {
      if (!row.isConnected || !connected.has(row)) {
        entry.actionRoot.unmount();
        entry.cardRoot?.unmount();
        entry.actionHost.remove();
        entry.cardRow.remove();
        entry.spacerRow.remove();
        this.restoreCardShell(entry);
        this.restoreRow(row);
        this.entryByCardRow.delete(entry.cardRow);
        this.entries.delete(row);
      }
    }

    const immediateCount = Math.min(IMMEDIATE_ROW_BATCH, pendingNew.length);
    for (let index = 0; index < immediateCount; index += 1) {
      const info = pendingNew[index]!;
      this.ensureRow(info);
    }
    if (pendingNew.length > immediateCount) {
      this.pendingRowQueue = pendingNew.slice(immediateCount);
    }

    this.sync();
    if (this.pendingRowQueue.length > 0) {
      this.scheduleNextRowChunk();
    }
  }

  private ensureRow(info: SeiProcessRow): void {
    const existing = this.entries.get(info.row);
    if (
      existing &&
      existing.actionHost.isConnected &&
      existing.cardRow.isConnected &&
      existing.spacerRow.isConnected
    ) {
      const processChanged = existing.processNumber !== info.processNumber;
      const specificationChanged = existing.specification !== info.specification;
      const processTypeChanged = existing.processType !== info.processType;
      const nextHighlight = this.paintedHighlight(info.processNumber, info.highlight);
      const highlightChanged = existing.highlight !== nextHighlight;
      existing.processNumber = info.processNumber;
      existing.specification = info.specification;
      existing.processType = info.processType;
      existing.url = info.url;
      existing.anchor = info.anchor;
      existing.highlight = nextHighlight;
      if (processChanged || specificationChanged || processTypeChanged || highlightChanged) {
        existing.actionRoot.render(
          <RowAction
            processNumber={existing.processNumber}
            specification={existing.specification}
            processType={existing.processType}
            highlight={existing.highlight}
          />,
        );
        existing.cardRoot?.render(
          <ProcessRowCards
            processNumber={existing.processNumber}
            compact
            highlight={existing.highlight}
          />,
        );
      }
      return;
    }

    if (existing) {
      existing.actionRoot.unmount();
      existing.cardRoot?.unmount();
      existing.actionHost.remove();
      existing.cardRow.remove();
      existing.spacerRow.remove();
      this.restoreCardShell(existing);
      this.entryByCardRow.delete(existing.cardRow);
      this.entries.delete(info.row);
    }

    const actionCell = findActionCell(info.row, info.anchor);
    if (!actionCell) return;

    const action = createShadowHost();
    action.host.style.display = 'inline-flex';
    action.host.style.verticalAlign = 'middle';
    action.host.style.marginLeft = '3px';
    // Sempre imediatamente após o número do processo, não ao lado das etiquetas.
    if (info.anchor.parentElement) {
      info.anchor.insertAdjacentElement('afterend', action.host);
    } else {
      actionCell.appendChild(action.host);
    }
    const actionRoot = mountReact(
      action.container,
      <RowAction
        processNumber={info.processNumber}
        specification={info.specification}
        processType={info.processType}
        highlight={this.paintedHighlight(info.processNumber, info.highlight)}
      />,
    );

    const cardRow = document.createElement('tr');
    cardRow.setAttribute('data-sei-flow-card-row', '');
    cardRow.style.border = '0';
    cardRow.style.background = 'transparent';
    const cell = document.createElement('td');
    cell.colSpan = Math.max(1, info.row.cells.length);
    cell.style.padding = '0';
    cell.style.border = '0';
    cell.style.background = 'transparent';

    const card = createShadowHost();
    card.host.style.display = 'block';
    card.host.style.padding = '0';
    card.host.style.margin = '0';
    cell.appendChild(card.host);
    cardRow.appendChild(cell);
    info.row.insertAdjacentElement('afterend', cardRow);

    const spacerRow = document.createElement('tr');
    spacerRow.setAttribute('data-sei-flow-spacer', '');
    spacerRow.setAttribute('aria-hidden', 'true');
    const spacerCell = document.createElement('td');
    spacerCell.colSpan = Math.max(1, info.row.cells.length);
    spacerCell.style.height = '14px';
    spacerCell.style.padding = '0';
    spacerCell.style.border = '0';
    spacerCell.style.background = 'transparent';
    spacerRow.appendChild(spacerCell);
    cardRow.insertAdjacentElement('afterend', spacerRow);

    const entry: RowEntry = {
      row: info.row,
      anchor: info.anchor,
      processNumber: info.processNumber,
      specification: info.specification,
      processType: info.processType,
      url: info.url,
      highlight: this.paintedHighlight(info.processNumber, info.highlight),
      actionHost: action.host,
      actionRoot,
      cardRow,
      cardContainer: card.container,
      cardRoot: null,
      spacerRow,
    };
    this.entries.set(info.row, entry);
    this.entryByCardRow.set(cardRow, entry);
  }

  private sync(): void {
    const state = listStore.get();
    let visibleRows = 0;
    let visibleCards = 0;

    // Fase 1: calcula visibilidade e atualiza destaque/filtro de todas as linhas.
    const items = Array.from(this.entries.values(), (entry) => {
      const cards = state.cardsByProcess.get(entry.processNumber) ?? EMPTY_CARDS;
      const visible = matchesProcess(
        {
          processNumber: entry.processNumber,
          specification: entry.specification,
          cards,
        },
        state.filters,
      );

      const highlight = this.paintedHighlight(
        entry.processNumber,
        isHighlighted(entry.row, entry.anchor),
      );
      if (highlight !== entry.highlight) {
        entry.highlight = highlight;
        entry.actionRoot.render(
          <RowAction
            processNumber={entry.processNumber}
            specification={entry.specification}
            processType={entry.processType}
            highlight={highlight}
          />,
        );
        entry.cardRoot?.render(
          <ProcessRowCards
            processNumber={entry.processNumber}
            compact
            highlight={highlight}
          />,
        );
      }

      this.applyFilter(entry.row, visible);
      return { entry, cards, visible, highlight, rowVisible: false };
    });

    // Fase 2: agrupa leituras de estilo computado sem intercalar com escritas de DOM.
    for (const item of items) {
      if (!item.visible) continue;
      item.rowVisible = window.getComputedStyle(item.entry.row).display !== 'none';
    }

    // Fase 3: aplica escritas de DOM e separa candidatas para montagem preguiçosa.
    const mountCandidates: RowEntry[] = [];
    for (const item of items) {
      const { entry, cards, visible, highlight, rowVisible } = item;
      if (visible && rowVisible) {
        visibleRows += 1;
        visibleCards += cards.length;
      }
      const shouldShowCards = visible && rowVisible && cards.length > 0;

      entry.cardRow.style.display = shouldShowCards ? '' : 'none';
      entry.spacerRow.style.display = visible && rowVisible ? '' : 'none';
      this.applyCardShell(entry, cards.length > 0, highlight);

      if (cards.length > 0) {
        if (!entry.cardRoot && shouldShowCards) {
          mountCandidates.push(entry);
        }
      } else if (entry.cardRoot) {
        entry.cardRoot.unmount();
        entry.cardRoot = null;
        this.cardObserver?.unobserve(entry.cardRow);
      }
    }

    // Fase 4: lê geometria em lote e monta/observa os cartões visíveis.
    if (mountCandidates.length > 0) {
      if (!this.cardObserver) {
        for (const entry of mountCandidates) {
          this.mountCardsForRow(entry.cardRow);
        }
      } else {
        const viewportHeight = window.innerHeight;
        const rects = mountCandidates.map((entry) => entry.cardRow.getBoundingClientRect());
        for (let index = 0; index < mountCandidates.length; index += 1) {
          const entry = mountCandidates[index]!;
          const rect = rects[index]!;
          const nearViewport = rect.top < viewportHeight + 300 && rect.bottom > -300;
          if (nearViewport) {
            this.mountCardsForRow(entry.cardRow);
          } else {
            this.cardObserver.observe(entry.cardRow);
          }
        }
      }
    }

    setRowCounts({
      total: this.entries.size + this.pendingRowQueue.length,
      visible: visibleRows,
      cards: visibleCards,
    });
  }

  private mountCardsForRow(cardRow: HTMLTableRowElement): void {
    const entry = this.entryByCardRow.get(cardRow);
    if (!entry || entry.cardRoot || cardRow.style.display === 'none') return;
    const cards = listStore.get().cardsByProcess.get(entry.processNumber) ?? EMPTY_CARDS;
    if (cards.length === 0) return;
    this.cardObserver?.unobserve(cardRow);
    entry.cardRoot = mountReact(
      entry.cardContainer,
      <ProcessRowCards
        processNumber={entry.processNumber}
        compact
        highlight={entry.highlight}
      />,
    );
  }

  private queueProcessCatalog(infos: SeiProcessRow[]): void {
    const records = infos
      .filter((info) => Boolean(info.processNumber))
      .map((info) => ({
        number: info.processNumber,
        specification: info.specification,
        processType: info.processType,
        url: info.url,
        origin: info.origin,
        unread: info.highlight,
        assignee: info.assignee,
        markers: info.markers,
      }));
    if (records.length === 0) return;

    const signature = records
      .map(
        (record) =>
          `${record.number}|${record.specification}|${record.processType}|${record.url}|${record.unread ? 1 : 0}|${record.assignee ?? ''}|${(record.markers ?? []).join(',')}`,
      )
      .join('\n');
    if (signature === this.catalogSignature || signature === this.catalogPendingSignature) return;
    this.catalogPendingSignature = signature;

    if (this.catalogTimer) window.clearTimeout(this.catalogTimer);
    this.catalogTimer = window.setTimeout(() => {
      this.catalogTimer = null;
      void callRpc('processes:upsert', { processes: records })
        .then((result) => {
          // Só considera a assinatura enviada depois do sucesso: se o worker
          // reiniciar, a próxima reconciliação precisa tentar de novo.
          this.catalogSignature = signature;
          this.catalogPendingSignature = '';
          if (result.rulesApplied > 0) void loadList();
          if ((result.rulesFailed ?? 0) > 0) this.scheduleCatalogRetry(infos);
        })
        .catch(() => {
          this.catalogPendingSignature = '';
          this.scheduleCatalogRetry(infos);
        });
    }, 1_200);
  }

  private scheduleCatalogRetry(infos: SeiProcessRow[]): void {
    if (this.destroyed || this.catalogTimer) return;
    this.catalogTimer = window.setTimeout(() => {
      this.catalogTimer = null;
      this.queueProcessCatalog(infos);
    }, 60_000);
  }

  private applyFilter(row: HTMLTableRowElement, visible: boolean): void {
    if (!visible) {
      if (!row.dataset.seiFlowFilterHidden) {
        row.dataset.seiFlowOriginalDisplay = row.style.display;
        row.dataset.seiFlowFilterHidden = '1';
      }
      row.style.display = 'none';
      return;
    }
    this.restoreRow(row);
  }

  private restoreRow(row: HTMLTableRowElement): void {
    if (!row.dataset.seiFlowFilterHidden) return;
    row.style.display = row.dataset.seiFlowOriginalDisplay ?? '';
    delete row.dataset.seiFlowFilterHidden;
    delete row.dataset.seiFlowOriginalDisplay;
  }
}

declare global {
  interface Window {
    __seiFlowListManager?: ListManager;
  }
}

export function startListManager(): () => void {
  window.__seiFlowListManager?.destroy();
  const manager = new ListManager();
  window.__seiFlowListManager = manager;
  void manager.start();
  return () => {
    manager.destroy();
    if (window.__seiFlowListManager === manager) delete window.__seiFlowListManager;
  };
}
