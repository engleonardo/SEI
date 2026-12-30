import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TrelloBoard, TrelloLabel, TrelloList, TrelloMember } from '../../../core/domain/types';
import {
  DEFAULT_DUE_SOON_DAYS,
  DEFAULT_STALE_DAYS,
  MAX_DUE_SOON_DAYS,
  MAX_STALE_DAYS,
  RULE_ACTION_LABELS,
  RULE_COMMENT_PLACEHOLDERS,
  RULE_TRIGGER_LABELS,
  createRule,
  newRuleId,
  ruleConflicts,
  ruleIssue,
  ruleRunCardCount,
  ruleRunChangeCount,
  type Rule,
  type RuleAction,
  type RuleActionType,
  type RuleRun,
  type RuleTrigger,
  type RuleTriggerType,
} from '../../../core/domain/rules';
import { instantiateRecipe } from '../../../core/domain/rule-recipes';
import { parseRulesImport } from '../../../core/domain/rule-import';
import { copyRulesToBoard } from '../../../core/domain/rule-copy';
import { callRpc, errorMessage } from '../../../core/messaging/client';
import type { RuleStats } from '../../../core/storage/rule-stats';
import type { RuleLogEntry } from '../../../core/storage/rule-log';
import type { ChecklistTemplate } from '../../../core/storage/checklist-templates';
import { watchSyncChanges } from '../../../core/storage/sync-tick';
import { Icon } from '../../../ui/icons';
import { formatDateTimeBR } from '../../../ui/utils';
import { ConfirmDialog, Modal } from '../../../ui/components/Modal';
import { ChecklistTemplatesManager } from './ChecklistTemplatesManager';
import { RuleActionOptions } from './rules/RuleActionOptions';
import { RuleApplyPreviewModal, type RulePreviewItem } from './rules/RuleApplyPreviewModal';
import { RuleConditionsEditor } from './rules/RuleConditionsEditor';
import { RuleRecipesModal } from './rules/RuleRecipesModal';
import { RuleRunsHistory } from './rules/RuleRunsHistory';
import { RuleTesterModal } from './rules/RuleTesterModal';
import { SectionCard, Spinner, StatusPill, type Notice } from './shared';

const UNASSIGNED_BOARD = '__none__';
const RULE_GROUP_KEY = 'sei-flow:rules:group:v1';

const TRIGGER_ORDER: RuleTriggerType[] = [
  'created',
  'completed',
  'reopened',
  'enterList',
  'leaveList',
  'enterAnyList',
  'seiUpdated',
  'seiAssigned',
  'seiMarkerAdded',
  'processLinked',
  'processUnlinked',
  'labelAdded',
  'labelRemoved',
  'memberAdded',
  'memberRemoved',
  'checklistItemCompleted',
  'checklistCompleted',
  'attachmentAdded',
  'dueDateChanged',
  'dueSoon',
  'overdue',
  'staleDays',
];

export function RulesSection({
  boards,
  notify,
  demoMode = false,
}: {
  boards: TrelloBoard[];
  notify: (notice: Notice) => void;
  demoMode?: boolean;
}) {
  const [rules, setRules] = useState<Rule[]>([]);
  const [activeBoardId, setActiveBoardId] = useState('');
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [lists, setLists] = useState<Record<string, TrelloList[]>>({});
  const [labels, setLabels] = useState<Record<string, TrelloLabel[]>>({});
  const [members, setMembers] = useState<Record<string, TrelloMember[]>>({});
  const [busyRule, setBusyRule] = useState<string | null>(null);
  const [confirmApply, setConfirmApply] = useState<{
    rule: Rule;
    matching: number;
    total: number;
    items: RulePreviewItem[];
  } | null>(null);
  const [applying, setApplying] = useState(false);
  const [runs, setRuns] = useState<RuleRun[]>([]);
  const [stats, setStats] = useState<RuleStats>({});
  const [log, setLog] = useState<RuleLogEntry[]>([]);
  const [checklistTemplates, setChecklistTemplates] = useState<ChecklistTemplate[]>([]);
  const [undoRun, setUndoRun] = useState<RuleRun | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'error'>('saved');
  const [exportOpen, setExportOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [pendingReplace, setPendingReplace] = useState<Rule[] | null>(null);
  const [draftRuleId, setDraftRuleId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const [copySource, setCopySource] = useState('');
  const [copyTarget, setCopyTarget] = useState('');
  const [copying, setCopying] = useState(false);
  const [recipesOpen, setRecipesOpen] = useState(false);
  const [testingRule, setTestingRule] = useState<Rule | null>(null);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => {
    try {
      const raw = window.localStorage.getItem('sei-flow:rules:collapsed:v1');
      if (!raw) return new Set();
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return new Set();
      return new Set(parsed.filter((item): item is string => typeof item === 'string'));
    } catch {
      return new Set();
    }
  });
  const queue = useRef<Promise<void>>(Promise.resolve());
  const saveSeq = useRef(0);
  const pendingSaves = useRef(0);
  const rulesRef = useRef<Rule[]>([]);
  const textSaveTimer = useRef<number | null>(null);
  const textSaveDirty = useRef(false);
  const mountedRef = useRef(true);
  const requestedListsRef = useRef(new Set<string>());
  const ruleRefs = useRef<Map<string, HTMLElement>>(new Map());
  const pendingFocusRuleId = useRef<string | null>(null);
  const highlightTimer = useRef<number | null>(null);
  const [highlightRuleId, setHighlightRuleId] = useState<string | null>(null);
  const hasUnassignedRules = rules.some((rule) => !rule.boardId);

  const loadRuns = useCallback(async () => {
    try {
      const value = await callRpc('rules:runs', undefined);
      setRuns(Array.isArray(value) ? value : []);
    } catch {
      setRuns([]);
    }
  }, []);

  const loadStats = useCallback(async () => {
    try {
      const value = await callRpc('rules:stats', undefined);
      setStats(value && typeof value === 'object' ? value : {});
    } catch {
      setStats({});
    }
  }, []);

  const loadLog = useCallback(async () => {
    try {
      const value = await callRpc('rules:log', undefined);
      setLog(Array.isArray(value) ? value : []);
    } catch {
      setLog([]);
    }
  }, []);

  const loadChecklistTemplates = useCallback(async () => {
    try {
      const value = await callRpc('checklists:templates', undefined);
      setChecklistTemplates(Array.isArray(value) ? value : []);
    } catch {
      setChecklistTemplates([]);
    }
  }, []);

  const ensureBoardLists = useCallback((boardId: string) => {
    if (!boardId || requestedListsRef.current.has(boardId)) return;
    requestedListsRef.current.add(boardId);
    callRpc('trello:lists', { boardId, fresh: false })
      .then((boardLists) => {
        setLists((previous) => ({ ...previous, [boardId]: boardLists }));
      })
      .catch(() => {
        requestedListsRef.current.delete(boardId);
      });
  }, []);

  const loadBoardData = useCallback(
    async (boardId: string) => {
      if (!boardId) return;
      requestedListsRef.current.add(boardId);
      setLists((previous) => (previous[boardId] ? previous : { ...previous, [boardId]: [] }));
      setLabels((previous) => (previous[boardId] ? previous : { ...previous, [boardId]: [] }));
      setMembers((previous) => (previous[boardId] ? previous : { ...previous, [boardId]: [] }));
      try {
        const [boardLists, boardLabels, boardMembers] = await Promise.all([
          callRpc('trello:lists', { boardId, fresh: true }),
          callRpc('trello:board-labels', { boardId }),
          callRpc('trello:board-members', { boardId }).catch(() => [] as TrelloMember[]),
        ]);
        setLists((previous) => ({ ...previous, [boardId]: boardLists }));
        setLabels((previous) => ({ ...previous, [boardId]: boardLabels }));
        setMembers((previous) => ({ ...previous, [boardId]: boardMembers }));
      } catch (cause) {
        notify({ kind: 'error', text: errorMessage(cause) });
      }
    },
    [notify],
  );

  useEffect(() => {
    let active = true;
    callRpc('rules:list', undefined)
      .then((value) => {
        if (!active) return;
        rulesRef.current = value;
        setRules(value);
        setActiveBoardId((previous) => {
          if (previous === UNASSIGNED_BOARD) return previous;
          if (previous && value.some((rule) => rule.boardId === previous)) return previous;
          const assigned = value.find((rule) => rule.boardId)?.boardId;
          if (assigned) return assigned;
          if (value.some((rule) => !rule.boardId)) return UNASSIGNED_BOARD;
          return previous || '';
        });
        for (const rule of value) {
          for (const action of rule.actions) {
            if (action.targetBoardId) ensureBoardLists(action.targetBoardId);
          }
        }
      })
      .catch((cause) => {
        if (active) notify({ kind: 'error', text: errorMessage(cause) });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    void loadRuns();
    void loadStats();
    void loadLog();
    void loadChecklistTemplates();
    return () => {
      active = false;
    };
  }, [ensureBoardLists, loadChecklistTemplates, loadLog, loadRuns, loadStats, notify]);

  useEffect(() => {
    if (activeBoardId) return;
    const first = boards[0]?.id;
    if (first) setActiveBoardId(first);
  }, [boards, activeBoardId]);

  useEffect(() => {
    if (activeBoardId !== UNASSIGNED_BOARD || hasUnassignedRules) return;
    const first = boards[0]?.id;
    if (first) setActiveBoardId(first);
  }, [activeBoardId, boards, hasUnassignedRules]);

  useEffect(() => {
    if (activeBoardId && activeBoardId !== UNASSIGNED_BOARD) {
      void loadBoardData(activeBoardId);
    }
  }, [activeBoardId, loadBoardData]);

  useEffect(() => {
    return watchSyncChanges(() => {
      const focused = document.activeElement;
      if (
        focused instanceof HTMLTextAreaElement ||
        focused instanceof HTMLInputElement ||
        focused instanceof HTMLSelectElement ||
        (focused instanceof HTMLElement &&
          (focused.isContentEditable || Boolean(focused.closest('[contenteditable="true"]')))) ||
        pendingSaves.current > 0
      ) {
        return;
      }
      void callRpc('rules:list', undefined)
        .then((value) => {
          if (pendingSaves.current > 0) return;
          const next = Array.isArray(value) ? value : [];
          rulesRef.current = next;
          setRules(next);
        })
        .catch(() => undefined);
      void loadChecklistTemplates();
      void loadRuns();
    });
  }, [loadChecklistTemplates, loadRuns]);

  useEffect(() => {
    const closeMenus = (event: PointerEvent) => {
      const target = event.target;
      document
        .querySelectorAll<HTMLDetailsElement>('details.sfo-rule__add-condition[open]')
        .forEach((details) => {
          if (target instanceof Node && !details.contains(target)) {
            details.removeAttribute('open');
          }
        });
    };
    document.addEventListener('pointerdown', closeMenus, true);
    return () => document.removeEventListener('pointerdown', closeMenus, true);
  }, []);

  useEffect(() => {
    rulesRef.current = rules;
  }, [rules]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        'sei-flow:rules:collapsed:v1',
        JSON.stringify(Array.from(collapsedIds)),
      );
    } catch {
      // preferência local opcional
    }
  }, [collapsedIds]);

  const toggleCollapsed = useCallback((ruleId: string) => {
    setCollapsedIds((previous) => {
      const next = new Set(previous);
      if (next.has(ruleId)) next.delete(ruleId);
      else next.add(ruleId);
      return next;
    });
  }, []);

  const expandRule = useCallback((ruleId: string) => {
    setCollapsedIds((previous) => {
      if (!previous.has(ruleId)) return previous;
      const next = new Set(previous);
      next.delete(ruleId);
      return next;
    });
  }, []);

  const focusNewRule = useCallback(
    (ruleId: string) => {
      setRuleSearch('');
      setRuleStatus('all');
      expandRule(ruleId);
      pendingFocusRuleId.current = ruleId;
    },
    [expandRule],
  );

  const clearPendingTextSave = useCallback(() => {
    if (textSaveTimer.current !== null) {
      window.clearTimeout(textSaveTimer.current);
      textSaveTimer.current = null;
    }
    if (textSaveDirty.current) {
      textSaveDirty.current = false;
      pendingSaves.current = Math.max(0, pendingSaves.current - 1);
    }
  }, []);

  const flushTextSave = useCallback(
    (notifyOnError = true) => {
      if (textSaveTimer.current !== null) {
        window.clearTimeout(textSaveTimer.current);
        textSaveTimer.current = null;
      }
      if (!textSaveDirty.current) return;
      textSaveDirty.current = false;
      const payload = rulesRef.current;
      const seq = ++saveSeq.current;
      if (mountedRef.current) setSaveState('saving');
      queue.current = queue.current
        .then(async () => {
          await callRpc('rules:save', { rules: payload });
        })
        .then(() => {
          pendingSaves.current = Math.max(0, pendingSaves.current - 1);
          if (mountedRef.current && seq === saveSeq.current) setSaveState('saved');
        })
        .catch((cause) => {
          pendingSaves.current = Math.max(0, pendingSaves.current - 1);
          if (mountedRef.current && seq === saveSeq.current) setSaveState('error');
          if (notifyOnError && mountedRef.current) {
            notify({ kind: 'error', text: errorMessage(cause) });
          }
        });
    },
    [notify],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (highlightTimer.current !== null) {
        window.clearTimeout(highlightTimer.current);
        highlightTimer.current = null;
      }
      flushTextSave(false);
    };
  }, [flushTextSave]);

  const matchesActiveBoard = (rule: Rule) =>
    activeBoardId === UNASSIGNED_BOARD ? !rule.boardId : rule.boardId === activeBoardId;

  const boardRules = useMemo(
    () =>
      rules.filter((rule) =>
        activeBoardId === UNASSIGNED_BOARD ? !rule.boardId : rule.boardId === activeBoardId,
      ),
    [rules, activeBoardId],
  );

  const conflicts = useMemo(() => ruleConflicts(rules), [rules]);

  const syncNow = async () => {
    if (demoMode) {
      notify({ kind: 'info', text: 'Indisponível no modo sem Trello.' });
      return;
    }
    setSyncing(true);
    try {
      flushTextSave();
      await queue.current;
      const result = await callRpc('sync:config', { force: true });
      const fresh = await callRpc('rules:list', undefined);
      rulesRef.current = fresh;
      setRules(fresh);
      notify({
        kind: 'success',
        text: result.pulled
          ? 'Regras sincronizadas do Trello.'
          : result.pushed
            ? 'Configuração enviada ao Trello.'
            : 'A configuração já estava atualizada.',
      });
    } catch (cause) {
      notify({ kind: 'error', text: errorMessage(cause) });
    } finally {
      setSyncing(false);
    }
  };

  const persist = (next: Rule[], message?: string) => {
    clearPendingTextSave();
    rulesRef.current = next;
    setRules(next);
    const seq = ++saveSeq.current;
    pendingSaves.current += 1;
    setSaveState('saving');
    queue.current = queue.current
      .then(async () => {
        await callRpc('rules:save', { rules: next });
      })
      .then(() => {
        pendingSaves.current = Math.max(0, pendingSaves.current - 1);
        if (seq === saveSeq.current) setSaveState('saved');
        if (message) notify({ kind: 'success', text: message });
      })
      .catch((cause) => {
        pendingSaves.current = Math.max(0, pendingSaves.current - 1);
        if (seq === saveSeq.current) setSaveState('error');
        notify({ kind: 'error', text: errorMessage(cause) });
      });
  };

  const persistDebounced = (next: Rule[]) => {
    rulesRef.current = next;
    setRules(next);
    if (!textSaveDirty.current) {
      textSaveDirty.current = true;
      pendingSaves.current += 1;
    }
    setSaveState('saving');
    if (textSaveTimer.current !== null) window.clearTimeout(textSaveTimer.current);
    textSaveTimer.current = window.setTimeout(() => {
      textSaveTimer.current = null;
      flushTextSave();
    }, 450);
  };

  const saveNow = () => {
    clearPendingTextSave();
    const payload = rulesRef.current;
    const seq = ++saveSeq.current;
    pendingSaves.current += 1;
    setSaveState('saving');
    queue.current = queue.current
      .then(async () => {
        await callRpc('rules:save', { rules: payload });
      })
      .then(() => {
        pendingSaves.current = Math.max(0, pendingSaves.current - 1);
        if (seq !== saveSeq.current) return;
        setSaveState('saved');
        notify({ kind: 'success', text: 'Regras salvas.' });
      })
      .catch((cause) => {
        pendingSaves.current = Math.max(0, pendingSaves.current - 1);
        if (seq === saveSeq.current) setSaveState('error');
        notify({ kind: 'error', text: errorMessage(cause) });
      });
  };

  const exportRules = async (mode: 'clipboard' | 'file') => {
    if (rules.length === 0) {
      notify({ kind: 'info', text: 'Nenhuma regra para exportar.' });
      return;
    }
    const payload = {
      app: 'sei-flow-rules',
      version: 2,
      exportedAt: new Date().toISOString(),
      rules,
    };
    const json = JSON.stringify(payload, null, 2);

    try {
      if (mode === 'clipboard') {
        await navigator.clipboard.writeText(json);
        setExportOpen(false);
        notify({
          kind: 'success',
          text: `${rules.length} regra(s) copiada(s) para a área de transferência.`,
        });
        return;
      }

      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `sei-flow-regras-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setExportOpen(false);
      notify({ kind: 'success', text: `${rules.length} regra(s) exportada(s).` });
    } catch (cause) {
      notify({ kind: 'error', text: errorMessage(cause) });
    }
  };

  const openImport = () => {
    setImportText('');
    setImportError(null);
    setImportOpen(true);
  };

  const parseImportedRules = (): Rule[] | null => {
    try {
      const imported = parseRulesImport(importText);
      setImportError(null);
      return imported;
    } catch (cause) {
      setImportError(errorMessage(cause));
      return null;
    }
  };

  const commitImport = async (imported: Rule[], mode: 'merge' | 'replace') => {
    setImporting(true);
    try {
      if (mode === 'merge') flushTextSave();
      else clearPendingTextSave();
      await queue.current;
      const current = await callRpc('rules:list', undefined);
      const base = mode === 'merge' ? current : [];
      const map = new Map(base.map((rule) => [rule.id, rule]));
      for (const rule of imported) map.set(rule.id, rule);
      const next = Array.from(map.values());
      const saved = await callRpc('rules:save', { rules: next });
      saveSeq.current += 1;
      setSaveState('saved');
      rulesRef.current = saved;
      setRules(saved);

      const boardIds = new Set(saved.map((rule) => rule.boardId).filter(Boolean));
      for (const boardId of boardIds) void loadBoardData(boardId);

      const ignored = next.length - saved.length;
      notify({
        kind: ignored > 0 ? 'warning' : 'success',
        text:
          mode === 'merge'
            ? `${imported.length} regra(s) lida(s); ${saved.length} no total.${
                ignored > 0 ? ` ${ignored} ignorada(s) por formato inválido.` : ''
              }`
            : `${saved.length} regra(s) importada(s).${
                ignored > 0 ? ` ${ignored} ignorada(s) por formato inválido.` : ''
              }`,
      });
      setImportOpen(false);
      setImportText('');
      setPendingReplace(null);
    } catch (cause) {
      notify({ kind: 'error', text: errorMessage(cause) });
    } finally {
      setImporting(false);
    }
  };

  const applyImport = (mode: 'merge' | 'replace') => {
    const imported = parseImportedRules();
    if (!imported) return;
    if (mode === 'replace') {
      setPendingReplace(imported);
      return;
    }
    void commitImport(imported, 'merge');
  };

  const updateRule = (ruleId: string, patch: Partial<Rule>, debounced = false) => {
    const next = rulesRef.current.map((rule) => (rule.id === ruleId ? { ...rule, ...patch } : rule));
    if (debounced) persistDebounced(next);
    else persist(next);
  };

  const updateTrigger = (ruleId: string, patch: Partial<RuleTrigger>, debounced = false) => {
    const next = rulesRef.current.map((rule) =>
      rule.id === ruleId ? { ...rule, trigger: { ...rule.trigger, ...patch } } : rule,
    );
    if (debounced) persistDebounced(next);
    else persist(next);
  };

  const assignRuleBoard = (rule: Rule, boardId: string) => {
    updateRule(rule.id, {
      boardId,
      trigger: {
        ...rule.trigger,
        listId: undefined,
        listIds: undefined,
        triggerLabelId: undefined,
        triggerMemberId: undefined,
        labelIds: undefined,
        excludeLabelIds: undefined,
        labelMode: undefined,
        memberIds: undefined,
      },
      actions: rule.actions.map((action) => ({
        ...action,
        listId: undefined,
        labelId: undefined,
        labelName: undefined,
        memberId: undefined,
        memberName: undefined,
      })),
    });
    if (boardId) {
      void loadBoardData(boardId);
      setActiveBoardId(boardId);
    }
  };

  const updateAction = (
    ruleId: string,
    index: number,
    patch: Partial<RuleAction>,
    debounced = false,
  ) => {
    const next = rulesRef.current.map((rule) => {
      if (rule.id !== ruleId) return rule;
      const actions = rule.actions.map((action, actionIndex) =>
        actionIndex === index ? { ...action, ...patch } : action,
      );
      return { ...rule, actions };
    });
    if (debounced) persistDebounced(next);
    else persist(next);
  };

  const addAction = (rule: Rule) => {
    const hasMove = rule.actions.some(
      (action) => action.type === 'moveToList' || action.type === 'moveToBoard',
    );
    const next = rulesRef.current.map((item) =>
      item.id === rule.id
        ? {
            ...item,
            actions: [
              ...item.actions,
              hasMove ? ({ type: 'moveToTop' } as RuleAction) : ({ type: 'moveToList' } as RuleAction),
            ],
          }
        : item,
    );
    persist(next);
  };

  const removeAction = (ruleId: string, index: number) => {
    const next = rulesRef.current.map((rule) =>
      rule.id === ruleId
        ? { ...rule, actions: rule.actions.filter((_, actionIndex) => actionIndex !== index) }
        : rule,
    );
    persist(next);
  };

  const removeRule = (ruleId: string) => {
    if (draftRuleId === ruleId) setDraftRuleId(null);
    persist(
      rulesRef.current.filter((rule) => rule.id !== ruleId),
      'Regra removida.',
    );
  };

  const moveRule = (ruleId: string, direction: -1 | 1) => {
    const index = boardRules.findIndex((rule) => rule.id === ruleId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= boardRules.length) return;
    const reordered = [...boardRules];
    const [moved] = reordered.splice(index, 1);
    if (!moved) return;
    reordered.splice(target, 0, moved);
    let cursor = 0;
    const next = rulesRef.current.map((rule) => (matchesActiveBoard(rule) ? reordered[cursor++]! : rule));
    persist(next, 'Ordem das regras atualizada.');
  };

  const duplicateRule = (rule: Rule) => {
    const index = rulesRef.current.findIndex((item) => item.id === rule.id);
    if (index < 0) return;
    const copy: Rule = {
      ...rule,
      id: newRuleId(),
      name: `${rule.name} (cópia)`,
      enabled: false,
      trigger: { ...rule.trigger },
      actions: rule.actions.map((action) => ({ ...action })),
    };
    const next = [...rulesRef.current];
    next.splice(index + 1, 0, copy);
    focusNewRule(copy.id);
    persist(next, 'Regra duplicada. Ajuste e ative quando quiser.');
  };

  const addRule = () => {
    const draft = createRule({
      name: '',
      enabled: false,
      boardId: activeBoardId === UNASSIGNED_BOARD ? '' : activeBoardId,
      actions: [],
      trigger: { type: 'completed' },
    });
    setRuleSort('order');
    setDraftRuleId(draft.id);
    focusNewRule(draft.id);
    persist([...rulesRef.current, draft], 'Regra criada. Escolha o gatilho e as ações.');
  };

  const useRecipe = (recipeId: string) => {
    const boardId = activeBoardId === UNASSIGNED_BOARD ? '' : activeBoardId;
    const created = instantiateRecipe(
      recipeId,
      boardId,
      boardLists(boardId),
      boardLabels(boardId),
    );
    if (!created) return;
    setDraftRuleId(null);
    setRecipesOpen(false);
    focusNewRule(created.id);
    persist(
      [...rulesRef.current, created],
      'Modelo adicionado (desativado). Revise os campos antes de ativar.',
    );
  };

  const openCopy = () => {
    const source =
      (activeBoardId &&
      activeBoardId !== UNASSIGNED_BOARD &&
      rules.some((rule) => rule.boardId === activeBoardId)
        ? activeBoardId
        : undefined) ??
      rules.find((rule) => rule.boardId)?.boardId ??
      boards[0]?.id ??
      '';
    const target = boards.find((board) => board.id !== source)?.id ?? '';
    setCopySource(source);
    setCopyTarget(target);
    setCopyOpen(true);
  };

  const copyRules = async () => {
    if (!copySource || !copyTarget || copySource === copyTarget) {
      notify({ kind: 'error', text: 'Escolha quadros de origem e destino diferentes.' });
      return;
    }
    const sourceRules = rules.filter((rule) => rule.boardId === copySource);
    if (sourceRules.length === 0) {
      notify({ kind: 'warning', text: 'O quadro de origem não tem regras.' });
      return;
    }
    setCopying(true);
    try {
      const [sourceLists, sourceLabels, targetLists, targetLabels] = await Promise.all([
        callRpc('trello:lists', { boardId: copySource, fresh: true }),
        callRpc('trello:board-labels', { boardId: copySource, fresh: true }),
        callRpc('trello:lists', { boardId: copyTarget, fresh: true }),
        callRpc('trello:board-labels', { boardId: copyTarget, fresh: true }),
      ]);

      const result = copyRulesToBoard(
        sourceRules,
        { lists: sourceLists, labels: sourceLabels },
        { lists: targetLists, labels: targetLabels },
        copyTarget,
      );

      if (result.copied === 0) {
        notify({
          kind: 'warning',
          text: 'Nenhuma regra pôde ser copiada: as listas ou etiquetas não existem no quadro de destino.',
        });
        return;
      }

      setLists((previous) => ({ ...previous, [copyTarget]: targetLists }));
      setLabels((previous) => ({ ...previous, [copyTarget]: targetLabels }));
      setActiveBoardId(copyTarget);

      persist(
        [...rulesRef.current, ...result.rules],
        `${result.copied} regra(s) copiada(s).${
          result.skipped > 0 ? ` ${result.skipped} ignorada(s) por lista/etiqueta ausente.` : ''
        }`,
      );
      setCopyOpen(false);
    } catch (cause) {
      notify({ kind: 'error', text: errorMessage(cause) });
    } finally {
      setCopying(false);
    }
  };

  const applyNow = async (rule: Rule) => {
    if (demoMode) {
      notify({ kind: 'info', text: 'Indisponível no modo sem Trello.' });
      return;
    }
    flushTextSave();
    await queue.current;
    const issue = ruleIssue(rule);
    if (issue) {
      notify({ kind: 'error', text: issue });
      return;
    }
    setBusyRule(rule.id);
    try {
      const preview = await callRpc('rules:preview-apply', { ruleId: rule.id });
      if (preview.applied === 0) {
        notify({
          kind: 'info',
          text: 'Nenhum cartão está na condição desta regra agora. Nada foi alterado.',
        });
        return;
      }
      setConfirmApply({
        rule,
        matching: preview.applied,
        total: preview.total,
        items: preview.items,
      });
    } catch (cause) {
      notify({ kind: 'error', text: errorMessage(cause) });
    } finally {
      setBusyRule(null);
    }
  };

  const confirmApplyNow = async () => {
    if (!confirmApply) return;
    setApplying(true);
    try {
      const result = await callRpc('rules:apply-now', { ruleId: confirmApply.rule.id });
      const failed = result.failed ?? 0;
      notify({
        kind: failed > 0 ? 'warning' : 'success',
        text:
          failed > 0
            ? `Regra aplicada em ${result.applied} de ${result.total} cartões; ${failed} falharam. Tente novamente.`
            : `Regra aplicada em ${result.applied} de ${result.total} cartões.`,
      });
      setConfirmApply(null);
      await Promise.all([loadRuns(), loadStats(), loadLog()]);
    } catch (cause) {
      notify({ kind: 'error', text: errorMessage(cause) });
    } finally {
      setApplying(false);
    }
  };

  const confirmUndoRun = async () => {
    if (!undoRun) return;
    setUndoing(true);
    try {
      const result = await callRpc('rules:undo', { runId: undoRun.id });
      notify({
        kind: 'success',
        text: `${result.reverted} de ${result.total} alterações revertidas em ${result.cards} cartões.`,
      });
      setUndoRun(null);
      await Promise.all([loadRuns(), loadStats(), loadLog()]);
    } catch (cause) {
      notify({ kind: 'error', text: errorMessage(cause) });
    } finally {
      setUndoing(false);
    }
  };

  const boardLists = useCallback((boardId: string) => lists[boardId] ?? [], [lists]);
  const boardLabels = useCallback((boardId: string) => labels[boardId] ?? [], [labels]);
  const boardMembers = useCallback((boardId: string) => members[boardId] ?? [], [members]);

  const triggerSummary = (rule: Rule) => {
    const label = RULE_TRIGGER_LABELS[rule.trigger.type];
    if (
      rule.trigger.type === 'enterList' ||
      rule.trigger.type === 'leaveList' ||
      rule.trigger.type === 'seiUpdated'
    ) {
      const list = boardLists(rule.boardId).find((item) => item.id === rule.trigger.listId);
      return list ? `${label} "${list.name}"` : label;
    }
    if (rule.trigger.type === 'memberAdded' || rule.trigger.type === 'memberRemoved') {
      if (rule.trigger.triggerMemberId) {
        const member = boardMembers(rule.boardId).find(
          (item) => item.id === rule.trigger.triggerMemberId,
        );
        if (member) return `${label} (${member.fullName || member.username})`;
      }
      return label;
    }
    if (rule.trigger.type === 'checklistItemCompleted') {
      const text = rule.trigger.checkItemText?.trim();
      return text ? `${label} ("${text}")` : label;
    }
    if (rule.trigger.type === 'staleDays') {
      return `${label} (${rule.trigger.staleDays ?? DEFAULT_STALE_DAYS} dia(s))`;
    }
    return label;
  };

  const clearStats = async () => {
    try {
      setStats(await callRpc('rules:clear-stats', undefined));
      notify({ kind: 'success', text: 'Contadores zerados.' });
    } catch (cause) {
      notify({ kind: 'error', text: errorMessage(cause) });
    }
  };

  const toggleRule = (rule: Rule) => {
    if (!rule.enabled) {
      if (draftRuleId === rule.id) {
        notify({ kind: 'error', text: 'Escolha o gatilho da regra antes de ativar.' });
        return;
      }
      const issue = ruleIssue(rule);
      if (issue) {
        notify({ kind: 'error', text: `Antes de ativar: ${issue}` });
        return;
      }
    }
    updateRule(rule.id, { enabled: !rule.enabled });
  };

  const [ruleSearch, setRuleSearch] = useState('');
  const [ruleStatus, setRuleStatus] = useState<'all' | 'on' | 'off'>('all');
  const [ruleSort, setRuleSort] = useState<'order' | 'name' | 'enabled' | 'trigger'>('order');
  const [ruleGroup, setRuleGroup] = useState<'none' | 'trigger'>(() => {
    try {
      return window.localStorage.getItem(RULE_GROUP_KEY) === 'none' ? 'none' : 'trigger';
    } catch {
      return 'trigger';
    }
  });

  const changeRuleGroup = (next: 'none' | 'trigger') => {
    setRuleGroup(next);
    try {
      window.localStorage.setItem(RULE_GROUP_KEY, next);
    } catch {
      // preferência local opcional
    }
  };

  const visibleRules = useMemo(() => {
    const query = ruleSearch.trim().toLowerCase();
    const filtered = boardRules.filter((rule) => {
      if (ruleStatus === 'on' && !rule.enabled) return false;
      if (ruleStatus === 'off' && rule.enabled) return false;
      if (!query) return true;
      const listName = (id: string | undefined) =>
        id ? (boardLists(rule.boardId).find((list) => list.id === id)?.name ?? '') : '';
      const labelName = (id: string) =>
        boardLabels(rule.boardId).find((label) => label.id === id)?.name ?? '';
      const memberName = (id: string | undefined) => {
        if (!id) return '';
        const member = boardMembers(rule.boardId).find((item) => item.id === id);
        return member ? member.fullName || member.username : '';
      };
      const parts = [
        rule.name,
        RULE_TRIGGER_LABELS[rule.trigger.type] ?? '',
        rule.trigger.checkItemText ?? '',
        memberName(rule.trigger.triggerMemberId),
        ...rule.actions.map((action) => RULE_ACTION_LABELS[action.type] ?? ''),
        ...(rule.trigger.labelIds ?? []).map(labelName),
        ...(rule.trigger.excludeLabelIds ?? []).map(labelName),
        ...rule.actions.map((action) => (action.type === 'moveToList' ? listName(action.listId) : '')),
        ...rule.actions.map((action) =>
          action.type === 'addLabel' || action.type === 'removeLabel' ? (action.labelName ?? '') : '',
        ),
        rule.trigger.type === 'enterList' || rule.trigger.type === 'leaveList'
          ? listName(rule.trigger.listId)
          : '',
      ];
      return parts.some((part) => part.toLowerCase().includes(query));
    });
    const sorted = [...filtered];
    if (ruleSort === 'name') sorted.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'pt-BR'));
    else if (ruleSort === 'enabled') sorted.sort((a, b) => Number(b.enabled) - Number(a.enabled));
    else if (ruleSort === 'trigger') {
      sorted.sort((a, b) => TRIGGER_ORDER.indexOf(a.trigger.type) - TRIGGER_ORDER.indexOf(b.trigger.type));
    }
    return sorted;
  }, [boardRules, boardLists, boardLabels, boardMembers, ruleSearch, ruleStatus, ruleSort]);

  const flatRuleItems = useMemo(() => {
    const items: Array<{ key: string; title?: string; count?: number; rule?: Rule }> = [];
    if (ruleGroup === 'trigger') {
      const groups = new Map<RuleTriggerType, Rule[]>();
      for (const type of TRIGGER_ORDER) groups.set(type, []);
      for (const rule of visibleRules) {
        const bucket = groups.get(rule.trigger.type);
        if (bucket) bucket.push(rule);
        else groups.set(rule.trigger.type, [rule]);
      }
      for (const [type, list] of groups) {
        if (list.length === 0) continue;
        items.push({
          key: `group-${type}`,
          title: RULE_TRIGGER_LABELS[type] ?? type,
          count: list.length,
        });
        for (const rule of list) items.push({ key: rule.id, rule });
      }
      return items;
    }
    for (const rule of visibleRules) items.push({ key: rule.id, rule });
    return items;
  }, [visibleRules, ruleGroup]);

  useEffect(() => {
    const targetId = pendingFocusRuleId.current;
    if (!targetId) return;
    const el = ruleRefs.current.get(targetId);
    if (!el) return;
    pendingFocusRuleId.current = null;
    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    const nameInput = el.querySelector<HTMLInputElement>('.sfo-rule__name');
    if (nameInput) {
      nameInput.focus();
      nameInput.select();
    }
    setHighlightRuleId(targetId);
    if (highlightTimer.current !== null) window.clearTimeout(highlightTimer.current);
    highlightTimer.current = window.setTimeout(() => {
      highlightTimer.current = null;
      setHighlightRuleId((current) => (current === targetId ? null : current));
    }, 2200);
  }, [flatRuleItems]);

  const hasRuleFilters = ruleSearch.trim().length > 0 || ruleStatus !== 'all';
  const clearRuleFilters = () => {
    setRuleSearch('');
    setRuleStatus('all');
  };

  const createRuleLabel = async (
    boardId: string,
    name: string,
    color: string,
  ): Promise<TrelloLabel | null> => {
    try {
      const created = await callRpc('trello:create-label', { boardId, name, color });
      setLabels((previous) => {
        const current = previous[boardId] ?? [];
        const next = [...current.filter((label) => label.id !== created.id), created].sort((a, b) =>
          (a.name || a.color || '').localeCompare(b.name || b.color || '', 'pt-BR'),
        );
        return { ...previous, [boardId]: next };
      });
      notify({ kind: 'success', text: `Etiqueta "${created.name || created.color}" criada.` });
      return created;
    } catch (cause) {
      notify({ kind: 'error', text: errorMessage(cause) });
      return null;
    }
  };

  const activeBoardName = boards.find((board) => board.id === activeBoardId)?.name ?? '';

  return (
    <>
      <SectionCard
        title="Regras automáticas"
        subtitle="Cada regra pertence a um quadro. Por padrão, só altera cartões vinculados ao SEI; cada regra pode liberar cartões sem vínculo. Use as setas para mudar a ordem; cadeia limitada a 5 níveis."
        icon="refresh"
        footer={
          <div className="sfo-actions">
            <button type="button" className="sfo-btn" onClick={saveNow} disabled={saveState === 'saving'}>
              {saveState === 'saving' ? <Spinner /> : <Icon name="check" size={14} />}
              Salvar regras
            </button>
            <button
              type="button"
              className="sfo-btn"
              onClick={() => setExportOpen(true)}
              disabled={rules.length === 0}
            >
              <Icon name="external" size={14} />
              Exportar regras
            </button>
            <button type="button" className="sfo-btn" onClick={openImport}>
              <Icon name="link" size={14} />
              Importar regras
            </button>
            <button
              type="button"
              className="sfo-btn"
              onClick={openCopy}
              disabled={rules.length === 0 || boards.length < 2}
              title="Copiar as regras de um quadro para outro"
            >
              <Icon name="copy" size={14} />
              Copiar regras
            </button>
            <span className="sfo-hint">
              Backup completo (configurações + regras) em Opções → Backup e importação.
            </span>
            <span className={`sfo-rules-save${saveState === 'error' ? ' sfo-rules-save--error' : ''}`}>
              {saveState === 'saving' ? (
                <Spinner />
              ) : (
                <Icon name={saveState === 'error' ? 'alert' : 'check'} size={13} />
              )}
              {saveState === 'saving'
                ? 'Salvando…'
                : saveState === 'error'
                  ? 'Falha ao salvar'
                  : 'Salvo automaticamente'}
            </span>
            <span style={{ flex: 1 }} />
            {Object.keys(stats).length > 0 && (
              <button type="button" className="sfo-btn sfo-btn--sm" onClick={() => void clearStats()}>
                Zerar contadores
              </button>
            )}
          </div>
        }
      >
        <RuleRunsHistory runs={runs} onRequestUndo={(run) => setUndoRun(run)} />

        <div className="sfo-rules-board">
          <div className="sfo-field sfo-rules-board__field">
            <label htmlFor="sfo-rules-board">Quadro das regras</label>
            <select
              id="sfo-rules-board"
              className="sfo-select"
              value={activeBoardId}
              onChange={(event) => setActiveBoardId(event.target.value)}
              disabled={loading || (boards.length === 0 && !hasUnassignedRules)}
            >
              {hasUnassignedRules && <option value={UNASSIGNED_BOARD}>Sem quadro (modelos)</option>}
              {boards.length === 0 && !hasUnassignedRules && (
                <option value="">Nenhum quadro carregado</option>
              )}
              {boards.map((board) => (
                <option key={board.id} value={board.id}>
                  {board.name}
                </option>
              ))}
            </select>
          </div>
          <span className="sfo-hint sfo-rules-board__hint">
            {demoMode
              ? 'Modo sem Trello: as listas e etiquetas são de exemplo; aplicar regras fica indisponível.'
              : activeBoardId === UNASSIGNED_BOARD
                ? 'Atribua um quadro a cada modelo para configurar listas e etiquetas. Use “Copiar regras” para levar automações para outro quadro.'
                : 'As listas, etiquetas e responsáveis de cada regra são deste quadro.'}
          </span>
          <button
            type="button"
            className="sfo-btn sfo-btn--sm sfo-btn--primary"
            onClick={addRule}
            disabled={loading}
          >
            <Icon name="plus" size={13} />
            Nova regra
          </button>
          <button
            type="button"
            className="sfo-btn sfo-btn--sm"
            onClick={() => setRecipesOpen(true)}
            disabled={loading}
          >
            <Icon name="checklist" size={13} />
            Modelos prontos
          </button>
          <button
            type="button"
            className="sfo-btn sfo-btn--sm"
            onClick={() => void syncNow()}
            disabled={syncing || demoMode}
            title={
              demoMode ? 'Indisponível no modo sem Trello' : 'Buscar as regras salvas na sua conta do Trello'
            }
          >
            {syncing ? <Spinner /> : <Icon name="refresh" size={13} />}
            Sincronizar agora
          </button>
        </div>

        {boardRules.length > 0 && (
          <div className="sfo-rules-tools">
            <div className="sfo-rules-tools__search">
              <Icon name="search" size={13} />
              <input
                className="sfo-input"
                placeholder="Buscar por nome, gatilho, lista ou etiqueta"
                value={ruleSearch}
                onChange={(event) => setRuleSearch(event.target.value)}
                aria-label="Buscar regras"
              />
            </div>
            <div className="sfo-rules-tools__chips" role="group" aria-label="Filtrar regras por situação">
              {(
                [
                  ['all', 'Todas'],
                  ['on', 'Ativas'],
                  ['off', 'Inativas'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={`sfo-chip${ruleStatus === value ? ' is-active' : ''}`}
                  aria-pressed={ruleStatus === value}
                  onClick={() => setRuleStatus(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            <label className="sfo-rules-tools__select">
              <span>Ordem</span>
              <select
                className="sfo-select"
                value={ruleSort}
                onChange={(event) =>
                  setRuleSort(event.target.value as 'order' | 'name' | 'enabled' | 'trigger')
                }
                aria-label="Ordenar regras"
              >
                <option value="order">Ordem de avaliação</option>
                <option value="name">Nome (A-Z)</option>
                <option value="enabled">Ativas primeiro</option>
                <option value="trigger">Gatilho</option>
              </select>
            </label>
            <label className="sfo-rules-tools__select">
              <span>Agrupar</span>
              <select
                className="sfo-select"
                value={ruleGroup}
                onChange={(event) => changeRuleGroup(event.target.value as 'none' | 'trigger')}
                aria-label="Agrupar regras"
              >
                <option value="none">Sem agrupamento</option>
                <option value="trigger">Por gatilho</option>
              </select>
            </label>
            {visibleRules.length >= 1 && (
              <button
                type="button"
                className="sfo-btn sfo-btn--sm"
                onClick={() => {
                  const allCollapsed = visibleRules.every((candidate) =>
                    collapsedIds.has(candidate.id),
                  );
                  setCollapsedIds((previous) => {
                    const next = new Set(previous);
                    if (allCollapsed) {
                      for (const candidate of visibleRules) next.delete(candidate.id);
                    } else {
                      for (const candidate of visibleRules) next.add(candidate.id);
                    }
                    return next;
                  });
                }}
              >
                <Icon
                  name={
                    visibleRules.every((candidate) => collapsedIds.has(candidate.id))
                      ? 'chevronDown'
                      : 'chevronUp'
                  }
                  size={13}
                />
                {visibleRules.every((candidate) => collapsedIds.has(candidate.id))
                  ? 'Expandir todas'
                  : 'Recolher todas'}
              </button>
            )}
            {hasRuleFilters && (
              <button type="button" className="sfo-btn sfo-btn--sm" onClick={clearRuleFilters}>
                Limpar filtros
              </button>
            )}
            <span className="sfo-hint sfo-rules-tools__count">
              {visibleRules.length} de {boardRules.length} regra(s)
            </span>
          </div>
        )}

        {loading ? (
          <div className="sfo-loading">
            <Spinner />
            <span>Carregando regras…</span>
          </div>
        ) : visibleRules.length === 0 ? (
          <p className="sfo-hint">
            {rules.length === 0
              ? 'Nenhuma regra configurada. Crie a primeira em “Nova regra” ou use “Modelos prontos”.'
              : boardRules.length === 0
                ? 'Nenhuma regra neste quadro. Crie uma em “Nova regra” ou troque o quadro acima.'
                : 'Nenhuma regra corresponde aos filtros. Ajuste a busca ou limpe os filtros acima.'}
          </p>
        ) : (
          <div className="sfo-rules">
            {flatRuleItems.map((item) => {
              if (!item.rule) {
                return (
                  <h3 key={item.key} className="sfo-rule-group__title">
                    {item.title}
                    <span>{item.count}</span>
                  </h3>
                );
              }
              const rule = item.rule;
              const index = boardRules.findIndex((candidate) => candidate.id === rule.id);
              const issue = ruleIssue(rule);
              const stat = stats[rule.id];
              const isDraft = draftRuleId === rule.id;
              const hasMultiLists = Array.isArray(rule.trigger.listIds);
              const isLabelTrigger =
                rule.trigger.type === 'labelAdded' || rule.trigger.type === 'labelRemoved';
              const isMemberTrigger =
                rule.trigger.type === 'memberAdded' || rule.trigger.type === 'memberRemoved';
              const isCollapsed = collapsedIds.has(rule.id);

              return (
                <article
                  key={rule.id}
                  ref={(el) => {
                    if (el) ruleRefs.current.set(rule.id, el);
                    else ruleRefs.current.delete(rule.id);
                  }}
                  className={`sfo-rule${rule.enabled ? ' sfo-rule--on' : ''}${isCollapsed ? ' sfo-rule--collapsed' : ''}${highlightRuleId === rule.id ? ' sfo-rule--highlight' : ''}`}
                >
                  <header className="sfo-rule__head">
                    <button
                      type="button"
                      className="sfo-icon-btn"
                      onClick={() => toggleCollapsed(rule.id)}
                      aria-expanded={!isCollapsed}
                      aria-label={isCollapsed ? 'Expandir regra' : 'Recolher regra'}
                      title={isCollapsed ? 'Expandir regra' : 'Recolher regra'}
                    >
                      <Icon name={isCollapsed ? 'chevronRight' : 'chevronDown'} size={14} />
                    </button>
                    <button
                      type="button"
                      className={`sfo-switch${rule.enabled ? ' sfo-switch--on' : ''}`}
                      onClick={() => toggleRule(rule)}
                      aria-pressed={rule.enabled}
                      aria-label={rule.enabled ? 'Desativar regra' : 'Ativar regra'}
                      title={rule.enabled ? 'Desativar regra' : 'Ativar regra'}
                    >
                      <span />
                    </button>
                    <input
                      className="sfo-input sfo-rule__name"
                      value={rule.name}
                      onChange={(event) => updateRule(rule.id, { name: event.target.value }, true)}
                      aria-label="Nome da regra"
                      placeholder="Nome da regra"
                    />
                    {rule.enabled ? (
                      <StatusPill tone="success">Ativa</StatusPill>
                    ) : (
                      <StatusPill tone="warning">Inativa</StatusPill>
                    )}
                    {stat && (
                      <span
                        className="sfo-rule__count"
                        title={`Aplicada ${stat.applied} ${stat.applied === 1 ? 'vez' : 'vezes'} · última em ${formatDateTimeBR(stat.lastAt)} (${stat.lastSource === 'manual' ? 'manual' : 'automática'})`}
                      >
                        <Icon name="refresh" size={11} />
                        {stat.applied}x
                      </span>
                    )}
                    <button
                      type="button"
                      className="sfo-icon-btn"
                      onClick={() => duplicateRule(rule)}
                      title="Duplicar regra"
                      aria-label="Duplicar regra"
                    >
                      <Icon name="copy" size={13} />
                    </button>
                    <div className="sfo-rule__order">
                      <button
                        type="button"
                        className="sfo-icon-btn"
                        onClick={() => moveRule(rule.id, -1)}
                        disabled={index === 0}
                        title="Mover regra para cima"
                        aria-label="Mover regra para cima"
                      >
                        <Icon name="chevronUp" size={13} />
                      </button>
                      <button
                        type="button"
                        className="sfo-icon-btn"
                        onClick={() => moveRule(rule.id, 1)}
                        disabled={index === boardRules.length - 1}
                        title="Mover regra para baixo"
                        aria-label="Mover regra para baixo"
                      >
                        <Icon name="chevronDown" size={13} />
                      </button>
                    </div>
                    <button
                      type="button"
                      className="sfo-icon-btn sfo-icon-btn--danger"
                      onClick={() => removeRule(rule.id)}
                      title="Remover regra"
                      aria-label="Remover regra"
                    >
                      <Icon name="trash" size={14} />
                    </button>
                  </header>

                  {isCollapsed ? (
                    <div className="sfo-rule__summary">
                      <span>
                        <strong>Quando:</strong>{' '}
                        {isDraft ? 'escolha o gatilho' : RULE_TRIGGER_LABELS[rule.trigger.type]}
                        {' · '}
                        <strong>Então:</strong> {rule.actions.length}{' '}
                        {rule.actions.length === 1 ? 'ação' : 'ações'}
                      </span>
                      {issue && (
                        <span className="sfo-rule__issue">
                          <Icon name="alert" size={12} />
                          {issue}
                        </span>
                      )}
                      <span className="sfo-rule__summary-actions">
                        <button
                          type="button"
                          className="sfo-btn sfo-btn--sm"
                          onClick={() => setTestingRule(rule)}
                          disabled={!rule.boardId || demoMode}
                        >
                          <Icon name="search" size={12} />
                          Testar
                        </button>
                        <button
                          type="button"
                          className="sfo-btn sfo-btn--sm"
                          onClick={() => void applyNow(rule)}
                          disabled={busyRule === rule.id || Boolean(issue) || demoMode}
                        >
                          {busyRule === rule.id ? <Spinner /> : <Icon name="refresh" size={12} />}
                          Aplicar agora
                        </button>
                      </span>
                    </div>
                  ) : (
                    <>
                  {!rule.boardId && (
                    <div className="sfo-rule__row">
                      <span className="sfo-rule__label">Quadro</span>
                      <select
                        className="sfo-select"
                        value={rule.boardId}
                        onChange={(event) => assignRuleBoard(rule, event.target.value)}
                        aria-label="Quadro da regra"
                      >
                        <option value="">Escolha o quadro</option>
                        {boards.map((board) => (
                          <option key={board.id} value={board.id}>
                            {board.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="sfo-rule__row">
                    <span className="sfo-rule__label">Vínculo</span>
                    <label className="sfo-checkbox">
                      <input
                        type="checkbox"
                        checked={rule.requiresSeiLink !== false}
                        onChange={(event) => updateRule(rule.id, { requiresSeiLink: event.target.checked })}
                      />
                      Aplicar somente a cartões vinculados ao SEI
                    </label>
                  </div>

                  <div className="sfo-rule__row">
                    <span className="sfo-rule__label">Quando</span>
                    <select
                      className="sfo-select"
                      value={isDraft ? '' : rule.trigger.type}
                      onChange={(event) => {
                        const nextType = event.target.value as RuleTriggerType;
                        setDraftRuleId(null);
                        updateTrigger(rule.id, {
                          type: nextType,
                          listId: undefined,
                          triggerLabelId:
                            nextType === 'labelAdded' || nextType === 'labelRemoved'
                              ? rule.trigger.triggerLabelId
                              : undefined,
                          triggerMemberId:
                            nextType === 'memberAdded' || nextType === 'memberRemoved'
                              ? rule.trigger.triggerMemberId
                              : undefined,
                          checkItemText:
                            nextType === 'checklistItemCompleted'
                              ? rule.trigger.checkItemText
                              : undefined,
                          dueWithinDays:
                            nextType === 'dueSoon'
                              ? (rule.trigger.dueWithinDays ?? DEFAULT_DUE_SOON_DAYS)
                              : undefined,
                          staleDays:
                            nextType === 'staleDays'
                              ? (rule.trigger.staleDays ?? DEFAULT_STALE_DAYS)
                              : undefined,
                        });
                      }}
                      aria-label="Condição da regra"
                    >
                      {isDraft && (
                        <option value="" disabled>
                          Escolha o gatilho
                        </option>
                      )}
                      {TRIGGER_ORDER.map((type) => (
                        <option key={type} value={type}>
                          {RULE_TRIGGER_LABELS[type]}
                        </option>
                      ))}
                    </select>

                    {!isDraft && rule.trigger.type !== 'enterAnyList' && !hasMultiLists && (
                      <select
                        className="sfo-select"
                        value={rule.trigger.listId ?? ''}
                        onChange={(event) =>
                          updateTrigger(rule.id, { listId: event.target.value || undefined })
                        }
                        disabled={!rule.boardId}
                        aria-label="Lista da condição"
                      >
                        <option value="">
                          {rule.trigger.type === 'enterList'
                            ? 'Escolha a lista'
                            : rule.trigger.type === 'leaveList'
                              ? 'Escolha a lista de saída'
                              : 'Qualquer lista'}
                        </option>
                        {boardLists(rule.boardId).map((list) => (
                          <option key={list.id} value={list.id}>
                            {list.name}
                          </option>
                        ))}
                      </select>
                    )}

                    {!isDraft && isLabelTrigger && (
                      <select
                        className="sfo-select"
                        value={rule.trigger.triggerLabelId ?? ''}
                        onChange={(event) =>
                          updateTrigger(rule.id, {
                            triggerLabelId: event.target.value || undefined,
                          })
                        }
                        disabled={!rule.boardId}
                        aria-label="Etiqueta do gatilho"
                      >
                        <option value="">Qualquer etiqueta</option>
                        {boardLabels(rule.boardId).map((label) => (
                          <option key={label.id} value={label.id}>
                            {label.name || label.color || 'Etiqueta'}
                          </option>
                        ))}
                      </select>
                    )}

                    {!isDraft && isMemberTrigger && (
                      <select
                        className="sfo-select"
                        value={rule.trigger.triggerMemberId ?? ''}
                        onChange={(event) =>
                          updateTrigger(rule.id, {
                            triggerMemberId: event.target.value || undefined,
                          })
                        }
                        disabled={!rule.boardId}
                        aria-label="Responsável do gatilho"
                      >
                        <option value="">Qualquer responsável</option>
                        {boardMembers(rule.boardId).map((member) => (
                          <option key={member.id} value={member.id}>
                            {member.fullName || member.username}
                          </option>
                        ))}
                      </select>
                    )}

                    {!isDraft && rule.trigger.type === 'checklistItemCompleted' && (
                      <input
                        className="sfo-input"
                        aria-label="Texto do item da checklist"
                        placeholder="Texto do item (ex.: Parecer, Assinatura — vazio = qualquer)"
                        value={rule.trigger.checkItemText ?? ''}
                        onChange={(event) =>
                          updateTrigger(
                            rule.id,
                            { checkItemText: event.target.value || undefined },
                            true,
                          )
                        }
                      />
                    )}

                    {!isDraft && rule.trigger.type === 'dueSoon' && (
                      <label className="sfo-rule__days">
                        <span>em até</span>
                        <input
                          className="sfo-input"
                          type="number"
                          min={0}
                          max={MAX_DUE_SOON_DAYS}
                          step={1}
                          value={rule.trigger.dueWithinDays ?? DEFAULT_DUE_SOON_DAYS}
                          onChange={(event) =>
                            updateTrigger(rule.id, {
                              dueWithinDays: Number.isFinite(event.target.valueAsNumber)
                                ? Math.max(0, Math.min(MAX_DUE_SOON_DAYS, Math.trunc(event.target.valueAsNumber)))
                                : DEFAULT_DUE_SOON_DAYS,
                            })
                          }
                          aria-label="Dias antes do vencimento"
                        />
                        <span>dia(s)</span>
                      </label>
                    )}

                    {!isDraft && rule.trigger.type === 'staleDays' && (
                      <label className="sfo-rule__days">
                        <span>há pelo menos</span>
                        <input
                          className="sfo-input"
                          type="number"
                          min={1}
                          max={MAX_STALE_DAYS}
                          step={1}
                          value={rule.trigger.staleDays ?? DEFAULT_STALE_DAYS}
                          onChange={(event) =>
                            updateTrigger(rule.id, {
                              staleDays: Number.isFinite(event.target.valueAsNumber)
                                ? Math.max(1, Math.min(MAX_STALE_DAYS, Math.trunc(event.target.valueAsNumber)))
                                : DEFAULT_STALE_DAYS,
                            })
                          }
                          aria-label="Dias sem atividade"
                        />
                        <span>dia(s) sem atividade</span>
                      </label>
                    )}
                  </div>

                  <RuleConditionsEditor
                    rule={rule}
                    lists={boardLists(rule.boardId)}
                    labels={boardLabels(rule.boardId)}
                    members={boardMembers(rule.boardId)}
                    onUpdateTrigger={(patch, debounced) => updateTrigger(rule.id, patch, debounced)}
                    onCreateLabel={
                      rule.boardId
                        ? (name, color) => createRuleLabel(rule.boardId, name, color)
                        : undefined
                    }
                  />

                  {rule.trigger.type === 'seiUpdated' && (
                    <p className="sfo-hint" style={{ margin: 0 }}>
                      Dispara uma vez por ciclo de novidade do processo no SEI (idempotente), em todos os
                      cartões vinculados neste quadro.
                    </p>
                  )}

                  {rule.trigger.type === 'seiAssigned' && (
                    <p className="sfo-hint" style={{ margin: 0 }}>
                      Dispara quando a atribuição do processo mudar no SEI e a extensão ler a lista atualizada.
                    </p>
                  )}

                  {rule.trigger.type === 'seiMarkerAdded' && (
                    <p className="sfo-hint" style={{ margin: 0 }}>
                      Dispara quando um novo marcador for detectado no processo SEI. Combine com a condição
                      “Marcador do SEI” para filtrar um marcador específico.
                    </p>
                  )}

                  {rule.trigger.type === 'dueDateChanged' && (
                    <p className="sfo-hint" style={{ margin: 0 }}>
                      Dispara quando o prazo de um cartão for definido ou alterado (pelo SEI Flow ou pelo Trello).
                    </p>
                  )}

                  {(rule.trigger.type === 'dueSoon' || rule.trigger.type === 'overdue') && (
                    <p className="sfo-hint" style={{ margin: 0 }}>
                      Verificado automaticamente a cada 15 minutos pelo alarme da extensão. Dispara uma única
                      vez por data de vencimento de cada cartão.
                    </p>
                  )}

                  {rule.trigger.type === 'staleDays' && (
                    <p className="sfo-hint" style={{ margin: 0 }}>
                      Verificado automaticamente a cada 15 minutos pelo alarme da extensão. Dispara uma vez
                      por ciclo de inatividade de cada cartão.
                    </p>
                  )}

                  {rule.trigger.type === 'created' && (
                    <p className="sfo-hint" style={{ margin: 0 }}>
                      Dispara quando o cartão é criado pela extensão (pelo SEI ou pelo painel).
                    </p>
                  )}

                  {rule.trigger.type === 'attachmentAdded' && (
                    <p className="sfo-hint" style={{ margin: 0 }}>
                      Dispara quando um arquivo ou link é anexado ao cartão (pelo SEI Flow ou pelo Trello).
                    </p>
                  )}

                  {rule.trigger.type === 'checklistItemCompleted' && (
                    <p className="sfo-hint" style={{ margin: 0 }}>
                      Dispara ao marcar qualquer item da checklist (ou apenas itens que contenham um dos termos
                      separados por vírgula).
                    </p>
                  )}

                  {(rule.trigger.type === 'memberAdded' || rule.trigger.type === 'memberRemoved') && (
                    <p className="sfo-hint" style={{ margin: 0 }}>
                      Detectado quando um responsável é adicionado ou removido no Trello durante a
                      sincronização.
                    </p>
                  )}

                  {(rule.trigger.type === 'processLinked' || rule.trigger.type === 'processUnlinked') && (
                    <p className="sfo-hint" style={{ margin: 0 }}>
                      Dispara ao vincular ou desvincular um processo SEI no cartão (pelo SEI Flow ou na
                      descrição no Trello).
                    </p>
                  )}

                  <div className="sfo-rule__actions">
                    <span className="sfo-rule__label">Então</span>
                    <div className="sfo-rule__action-list">
                      {rule.actions.map((action, actionIndex) => (
                        <div key={`${rule.id}-action-${actionIndex}`} className="sfo-rule__action">
                          <select
                            className="sfo-select"
                            value={action.type}
                            onChange={(event) => {
                              const nextType = event.target.value as RuleActionType;
                              updateAction(rule.id, actionIndex, {
                                type: nextType,
                                listId: undefined,
                                labelId: undefined,
                                labelName: undefined,
                                targetBoardId:
                                  nextType === 'createFollowUpCard' ? rule.boardId : undefined,
                                targetListId: undefined,
                                cloneCard: undefined,
                                keepSeiLinks: undefined,
                                memberId: undefined,
                                memberName: undefined,
                                days: undefined,
                                businessDays: undefined,
                                time: undefined,
                                fromCurrent: undefined,
                                onlyIfEmpty: undefined,
                                text: undefined,
                                mode: undefined,
                                templateId: undefined,
                                templateName: undefined,
                              });
                            }}
                            aria-label="Ação da regra"
                          >
                            {(Object.keys(RULE_ACTION_LABELS) as RuleActionType[]).map((type) => (
                              <option key={type} value={type}>
                                {RULE_ACTION_LABELS[type]}
                              </option>
                            ))}
                          </select>

                          <RuleActionOptions
                            rule={rule}
                            action={action}
                            boards={boards}
                            listsByBoard={lists}
                            labels={boardLabels(rule.boardId)}
                            members={boardMembers(rule.boardId)}
                            checklistTemplates={checklistTemplates}
                            onUpdate={(patch, debounced) =>
                              updateAction(rule.id, actionIndex, patch, debounced)
                            }
                            onEnsureBoardLists={ensureBoardLists}
                            onCreateLabel={
                              rule.boardId
                                ? (name, color) => createRuleLabel(rule.boardId, name, color)
                                : undefined
                            }
                          />

                          <button
                            type="button"
                            className="sfo-icon-btn sfo-icon-btn--danger"
                            onClick={() => removeAction(rule.id, actionIndex)}
                            title="Remover ação"
                            aria-label="Remover ação"
                            disabled={rule.actions.length <= 1}
                          >
                            <Icon name="close" size={13} />
                          </button>
                        </div>
                      ))}
                      <div className="sfo-rule__action-footer">
                        <button type="button" className="sfo-btn sfo-btn--sm" onClick={() => addAction(rule)}>
                          <Icon name="plus" size={13} />
                          Adicionar ação
                        </button>
                        <button
                          type="button"
                          className="sfo-btn sfo-btn--sm"
                          onClick={() => setTestingRule(rule)}
                          disabled={!rule.boardId || demoMode}
                          title="Simular esta regra em um cartão sem alterar o Trello"
                        >
                          <Icon name="search" size={13} />
                          Testar
                        </button>
                        <button
                          type="button"
                          className="sfo-btn sfo-btn--sm"
                          onClick={() => void applyNow(rule)}
                          disabled={busyRule === rule.id || Boolean(issue) || demoMode}
                          title={
                            demoMode
                              ? 'Indisponível no modo sem Trello'
                              : 'Ver prévia e aplicar esta regra nos cartões que já estão na condição'
                          }
                        >
                          {busyRule === rule.id ? <Spinner /> : <Icon name="refresh" size={13} />}
                          Aplicar agora
                        </button>
                      </div>
                      <p className="sfo-hint" style={{ margin: 0 }}>
                        Variáveis aceitas: {RULE_COMMENT_PLACEHOLDERS.join(', ')}.
                      </p>
                      {rule.actions.some((action) => action.type === 'applyChecklist') &&
                        checklistTemplates.length === 0 && (
                          <p className="sfo-hint" style={{ margin: 0 }}>
                            Nenhum modelo salvo. Abra a checklist de um cartão e use “Salvar como modelo”.
                          </p>
                        )}
                    </div>
                  </div>

                  {issue && (
                    <p className="sfo-rule__issue">
                      <Icon name="alert" size={12} />
                      {issue}
                    </p>
                  )}

                  {(conflicts[rule.id]?.length ?? 0) > 0 && (
                    <div className="sfo-rule__conflict">
                      <strong>
                        <Icon name="alert" size={12} /> Possível conflito com outra regra
                      </strong>
                      <ul>
                        {Array.from(new Set(conflicts[rule.id])).map((message) => (
                          <li key={message}>{message}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                    </>
                  )}
                </article>
              );
            })}
          </div>
        )}

        <details className="sfo-rule-log">
          <summary>
            <span className="sfo-rule-log__title">
              <Icon name="list" size={13} />
              Últimas execuções ({log.length})
            </span>
            <span className="sfo-rule-log__tools">
              <button
                type="button"
                className="sfo-btn sfo-btn--sm"
                onClick={(event) => {
                  event.preventDefault();
                  void loadLog();
                }}
              >
                Atualizar
              </button>
              <button
                type="button"
                className="sfo-btn sfo-btn--sm"
                onClick={(event) => {
                  event.preventDefault();
                  void callRpc('rules:clear-log', undefined).then(setLog);
                }}
              >
                Limpar
              </button>
            </span>
          </summary>
          {log.length === 0 ? (
            <p className="sfo-hint">
              Nenhuma regra foi aplicada ainda. Cada execução aparece aqui com o cartão e as ações.
            </p>
          ) : (
            <ul className="sfo-rule-log__list">
              {log.map((entry, index) => (
                <li key={`${entry.at}-${entry.ruleId}-${index}`}>
                  <span className="sfo-rule-log__time">{formatDateTimeBR(entry.at)}</span>
                  <strong>{entry.ruleName}</strong>
                  <span>{entry.cardName || entry.cardId}</span>
                  <span className="sfo-rule-log__source">
                    {entry.source === 'manual' ? 'manual' : 'automática'}
                  </span>
                  <span className="sfo-rule-log__actions">
                    {entry.actions.join(' · ') || 'sem ações registradas'}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </details>
      </SectionCard>

      <SectionCard
        title="Modelos de checklist"
        subtitle="Crie, confira e remova os modelos usados pela ação “Aplicar modelo de checklist”."
        icon="checklist"
      >
        <ChecklistTemplatesManager
          templates={checklistTemplates}
          onChanged={setChecklistTemplates}
          notify={notify}
        />
      </SectionCard>

      {recipesOpen && (
        <RuleRecipesModal
          boardName={activeBoardName}
          onSelect={useRecipe}
          onClose={() => setRecipesOpen(false)}
        />
      )}

      {testingRule && (
        <RuleTesterModal rule={testingRule} onClose={() => setTestingRule(null)} />
      )}

      {confirmApply && (
        <RuleApplyPreviewModal
          rule={confirmApply.rule}
          summary={triggerSummary(confirmApply.rule)}
          matching={confirmApply.matching}
          total={confirmApply.total}
          items={confirmApply.items}
          busy={applying}
          onConfirm={() => void confirmApplyNow()}
          onClose={() => setConfirmApply(null)}
        />
      )}

      {undoRun && (
        <ConfirmDialog
          title="Desfazer execução"
          message={`Serão revertidas ${ruleRunChangeCount(undoRun)} alterações feitas em ${ruleRunCardCount(undoRun)} cartões pela execução "${undoRun.ruleName}". Alterações posteriores feitas manualmente são preservadas.`}
          confirmLabel="Desfazer"
          busy={undoing}
          onConfirm={() => void confirmUndoRun()}
          onClose={() => setUndoRun(null)}
        />
      )}

      {exportOpen && (
        <Modal
          title="Exportar regras"
          subtitle={`${rules.length} regra(s) serão exportadas.`}
          size="sm"
          onClose={() => setExportOpen(false)}
          footer={
            <>
              <button type="button" className="sf-btn" onClick={() => setExportOpen(false)}>
                Cancelar
              </button>
              <button type="button" className="sf-btn" onClick={() => void exportRules('clipboard')}>
                <Icon name="list" size={14} />
                Copiar regras
              </button>
              <button
                type="button"
                className="sf-btn sf-btn--primary"
                onClick={() => void exportRules('file')}
              >
                <Icon name="external" size={14} />
                Baixar JSON
              </button>
            </>
          }
        >
          <p style={{ margin: 0, color: 'var(--sf-text-soft)', fontSize: 13 }}>
            Copie o JSON para colar em outro computador ou baixe um arquivo. O conteúdo inclui apenas as
            regras.
          </p>
        </Modal>
      )}

      {importOpen && (
        <Modal
          title="Importar regras"
          subtitle="Cole o JSON exportado pelo SEI Flow ou selecione o arquivo."
          onClose={() => {
            if (!importing) setImportOpen(false);
          }}
          footer={
            <>
              <button
                type="button"
                className="sf-btn"
                onClick={() => setImportOpen(false)}
                disabled={importing}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="sf-btn"
                onClick={() => applyImport('merge')}
                disabled={importing || !importText.trim()}
              >
                Adicionar às existentes
              </button>
              <button
                type="button"
                className="sf-btn sf-btn--primary"
                onClick={() => applyImport('replace')}
                disabled={importing || !importText.trim()}
              >
                {importing ? <span className="sf-spinner" /> : <Icon name="check" size={14} />}
                Substituir tudo
              </button>
            </>
          }
        >
          <div className="sf-field">
            <label htmlFor="sfo-import-rules-file">Arquivo JSON</label>
            <input
              id="sfo-import-rules-file"
              type="file"
              accept="application/json,.json"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                void file.text().then((text) => {
                  setImportText(text);
                  setImportError(null);
                });
              }}
            />
          </div>
          <div className="sf-field">
            <label htmlFor="sfo-import-rules-text">Ou cole as regras</label>
            <textarea
              id="sfo-import-rules-text"
              className="sf-input"
              style={{ minHeight: 150, fontFamily: 'ui-monospace, monospace', fontSize: 11.5 }}
              value={importText}
              onChange={(event) => {
                setImportText(event.target.value);
                setImportError(null);
              }}
              placeholder='{"app":"sei-flow-rules","rules":[...]}'
            />
          </div>
          {importError && (
            <p className="sf-hint" style={{ margin: 0, color: 'var(--sf-danger)' }}>
              {importError}
            </p>
          )}
          <p className="sf-hint" style={{ margin: 0 }}>
            <strong>Adicionar</strong> mantém as regras atuais e acrescenta as novas.{' '}
            <strong>Substituir tudo</strong> apaga as atuais e usa apenas as importadas.
          </p>
        </Modal>
      )}

      {copyOpen && (
        <Modal
          title="Copiar regras entre quadros"
          subtitle="As listas e etiquetas são associadas pelo nome."
          size="sm"
          onClose={() => {
            if (!copying) setCopyOpen(false);
          }}
          footer={
            <>
              <button type="button" className="sf-btn" onClick={() => setCopyOpen(false)} disabled={copying}>
                Cancelar
              </button>
              <button
                type="button"
                className="sf-btn sf-btn--primary"
                onClick={() => void copyRules()}
                disabled={copying || !copySource || !copyTarget || copySource === copyTarget}
              >
                {copying ? <span className="sf-spinner" /> : <Icon name="copy" size={14} />}
                Copiar regras
              </button>
            </>
          }
        >
          <div className="sf-field">
            <label htmlFor="sfo-copy-source">Quadro de origem</label>
            <select
              id="sfo-copy-source"
              className="sf-select"
              value={copySource}
              onChange={(event) => setCopySource(event.target.value)}
              disabled={copying}
            >
              {boards.map((board) => (
                <option key={board.id} value={board.id}>
                  {board.name}
                </option>
              ))}
            </select>
          </div>
          <div className="sf-field">
            <label htmlFor="sfo-copy-target">Quadro de destino</label>
            <select
              id="sfo-copy-target"
              className="sf-select"
              value={copyTarget}
              onChange={(event) => setCopyTarget(event.target.value)}
              disabled={copying}
            >
              {boards.map((board) => (
                <option key={board.id} value={board.id}>
                  {board.name}
                </option>
              ))}
            </select>
          </div>
          <p className="sf-hint" style={{ margin: 0 }}>
            As regras do quadro de origem são copiadas para o destino, associando listas e etiquetas pelo
            nome. Regras com listas ou etiquetas que não existem no destino são ignoradas.
          </p>
        </Modal>
      )}

      {pendingReplace && (
        <ConfirmDialog
          title="Substituir todas as regras"
          message={`As ${rules.length} regra(s) atuais serão substituídas por ${pendingReplace.length} regra(s) importadas. Essa ação não pode ser desfeita.`}
          confirmLabel="Substituir tudo"
          tone="danger"
          busy={importing}
          onConfirm={() => void commitImport(pendingReplace, 'replace')}
          onClose={() => setPendingReplace(null)}
        />
      )}
    </>
  );
}
