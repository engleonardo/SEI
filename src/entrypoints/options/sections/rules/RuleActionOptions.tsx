import {
  MAX_DATE_OFFSET_DAYS,
  type Rule,
  type RuleAction,
} from '../../../../core/domain/rules';
import type { TrelloBoard, TrelloLabel, TrelloList, TrelloMember } from '../../../../core/domain/types';
import type { ChecklistTemplate } from '../../../../core/storage/checklist-templates';
import { DescriptionEditor } from '../../../../ui/components/DescriptionEditor';
import { LabelMultiSelect } from './LabelMultiSelect';

interface RuleActionOptionsProps {
  rule: Rule;
  action: RuleAction;
  boards: TrelloBoard[];
  listsByBoard: Record<string, TrelloList[]>;
  labels: TrelloLabel[];
  members: TrelloMember[];
  checklistTemplates: ChecklistTemplate[];
  onUpdate: (patch: Partial<RuleAction>, debounced?: boolean) => void;
  onEnsureBoardLists: (boardId: string) => void;
  onCreateLabel?: (name: string, color: string) => Promise<TrelloLabel | null>;
}

export function RuleActionOptions({
  rule,
  action,
  boards,
  listsByBoard,
  labels,
  members,
  checklistTemplates,
  onUpdate,
  onEnsureBoardLists,
  onCreateLabel,
}: RuleActionOptionsProps) {
  const boardLists = listsByBoard[rule.boardId] ?? [];

  if (action.type === 'moveToList') {
    return (
      <select
        className="sfo-select"
        value={action.listId ?? ''}
        onChange={(event) => onUpdate({ listId: event.target.value || undefined })}
        disabled={!rule.boardId}
        aria-label="Lista de destino"
      >
        <option value="">Escolha a lista</option>
        {boardLists.map((list) => (
          <option key={list.id} value={list.id}>
            {list.name}
          </option>
        ))}
      </select>
    );
  }

  if (action.type === 'moveToPreviousList') {
    return (
      <select
        className="sfo-select"
        value={action.listId ?? ''}
        onChange={(event) => onUpdate({ listId: event.target.value || undefined })}
        disabled={!rule.boardId}
        aria-label="Lista alternativa caso não haja origem registrada"
        title="Opcional: usada somente se o cartão ainda não tiver lista anterior registrada"
      >
        <option value="">Sem lista alternativa (só mover se houver origem)</option>
        {boardLists.map((list) => (
          <option key={list.id} value={list.id}>
            Se não houver origem: {list.name}
          </option>
        ))}
      </select>
    );
  }

  if (action.type === 'moveToBoard') {
    const targetLists = action.targetBoardId ? (listsByBoard[action.targetBoardId] ?? []) : [];
    return (
      <div className="sfo-rule__inline-grid">
        <select
          className="sfo-select"
          value={action.targetBoardId ?? ''}
          onChange={(event) => {
            const nextBoardId = event.target.value || undefined;
            if (nextBoardId) onEnsureBoardLists(nextBoardId);
            onUpdate({ targetBoardId: nextBoardId, targetListId: undefined });
          }}
          aria-label="Quadro de destino"
        >
          <option value="">Escolha o quadro</option>
          {boards.map((board) => (
            <option key={board.id} value={board.id}>
              {board.name}
            </option>
          ))}
        </select>
        <select
          className="sfo-select"
          value={action.targetListId ?? ''}
          onChange={(event) => onUpdate({ targetListId: event.target.value || undefined })}
          disabled={!action.targetBoardId}
          aria-label="Lista de destino no quadro"
        >
          <option value="">Escolha a lista</option>
          {targetLists.map((list) => (
            <option key={list.id} value={list.id}>
              {list.name}
            </option>
          ))}
        </select>
      </div>
    );
  }

  if (action.type === 'addLabel' || action.type === 'removeLabel') {
    return (
      <LabelMultiSelect
        labels={labels}
        selectedIds={action.labelId ? [action.labelId] : []}
        onChange={(ids) => {
          const labelId = ids[0] ?? '';
          const label = labels.find((item) => item.id === labelId);
          onUpdate({ labelId: labelId || undefined, labelName: label?.name ?? '' });
        }}
        onCreate={onCreateLabel}
        disabled={!rule.boardId}
        multiple={false}
        placeholder="Escolha a etiqueta"
        ariaLabel="Etiqueta da ação"
      />
    );
  }

  if (action.type === 'addMember' || action.type === 'removeMember') {
    return (
      <select
        className="sfo-select"
        value={action.memberId ?? ''}
        onChange={(event) => {
          const member = members.find((item) => item.id === event.target.value);
          onUpdate({
            memberId: event.target.value || undefined,
            memberName: member?.fullName || member?.username || undefined,
          });
        }}
        disabled={!rule.boardId}
        aria-label="Responsável da ação"
      >
        <option value="">Escolha o responsável</option>
        {members.map((member) => (
          <option key={member.id} value={member.id}>
            {member.fullName || member.username}
          </option>
        ))}
      </select>
    );
  }

  if (action.type === 'setStartDate' || action.type === 'setDueDate') {
    return (
      <div className="sfo-rule__date-options">
        <label className="sfo-rule__days">
          <span>em</span>
          <input
            className="sfo-input"
            type="number"
            min={-MAX_DATE_OFFSET_DAYS}
            max={MAX_DATE_OFFSET_DAYS}
            step={1}
            value={action.days ?? 0}
            onChange={(event) =>
              onUpdate({
                days: Number.isFinite(event.target.valueAsNumber)
                  ? Math.trunc(event.target.valueAsNumber)
                  : 0,
              })
            }
            aria-label="Dias em relação à base"
          />
          <span>
            {action.businessDays
              ? Math.abs(action.days ?? 0) === 1
                ? 'dia útil'
                : 'dias úteis'
              : action.days === 1 || action.days === -1
                ? 'dia'
                : 'dias'}
          </span>
        </label>
        <label className="sfo-checkbox">
          <input
            type="checkbox"
            checked={action.businessDays === true}
            onChange={(event) => onUpdate({ businessDays: event.target.checked })}
          />
          dias úteis
        </label>
        <input
          className="sfo-input sfo-rule__time"
          type="time"
          value={action.time ?? ''}
          onChange={(event) => onUpdate({ time: event.target.value || undefined })}
          aria-label="Horário opcional"
          title="Horário local opcional (HH:MM)"
        />
        <select
          className="sfo-select"
          value={action.fromCurrent ? 'current' : 'trigger'}
          onChange={(event) => onUpdate({ fromCurrent: event.target.value === 'current' })}
          aria-label="Base do cálculo da data"
        >
          <option value="trigger">a partir do disparo</option>
          <option value="current">a partir da data atual</option>
        </select>
        <label className="sfo-checkbox">
          <input
            type="checkbox"
            checked={action.onlyIfEmpty === true}
            onChange={(event) => onUpdate({ onlyIfEmpty: event.target.checked })}
          />
          só se estiver vazio
        </label>
      </div>
    );
  }

  if (action.type === 'addComment') {
    return (
      <textarea
        className="sfo-input sfo-rule__comment"
        value={action.text ?? ''}
        onChange={(event) => onUpdate({ text: event.target.value }, true)}
        rows={2}
        maxLength={4000}
        placeholder="Ex.: Cartão movido em {data}. Processo {processo}."
        aria-label="Texto do comentário"
      />
    );
  }

  if (action.type === 'setDescription') {
    return (
      <div className="sfo-rule__text-action">
        <select
          className="sfo-select"
          value={action.mode ?? 'append'}
          onChange={(event) => onUpdate({ mode: event.target.value as RuleAction['mode'] })}
          aria-label="Como aplicar a descrição"
        >
          <option value="append">Adicionar abaixo do texto atual</option>
          <option value="prepend">Adicionar acima do texto atual</option>
          <option value="replace">Substituir a descrição</option>
        </select>
        <div className="sfo-rule__editor">
          <DescriptionEditor
            value={action.text ?? ''}
            onChange={(text) => onUpdate({ text }, true)}
            ariaLabel="Texto da descrição aplicado pela regra"
            placeholder="Texto aplicado na descrição. Aceita {processo}, {titulo}, {tipo}, {data}, {hora}, {lista}, {quadro}."
          />
        </div>
        {action.mode === 'replace' && (
          <p className="sfo-hint">
            A descrição atual do cartão será apagada e substituída por este texto.
          </p>
        )}
      </div>
    );
  }

  if (action.type === 'setCardName') {
    return (
      <div className="sfo-rule__text-action">
        <select
          className="sfo-select"
          value={action.mode ?? 'append'}
          onChange={(event) => onUpdate({ mode: event.target.value as RuleAction['mode'] })}
          aria-label="Como aplicar o nome"
        >
          <option value="prepend">Adicionar antes do nome</option>
          <option value="append">Adicionar depois do nome</option>
          <option value="replace">Substituir o nome</option>
        </select>
        <input
          className="sfo-input"
          value={action.text ?? ''}
          onChange={(event) => onUpdate({ text: event.target.value }, true)}
          maxLength={1000}
          placeholder="Ex.: [URGENTE] ou {processo} — {titulo}"
          aria-label="Texto do nome aplicado pela regra"
        />
      </div>
    );
  }

  if (action.type === 'createFollowUpCard') {
    const targetBoardId = action.targetBoardId || rule.boardId;
    const targetLists = targetBoardId ? (listsByBoard[targetBoardId] ?? []) : [];
    return (
      <div className="sfo-rule__text-action">
        <div className="sfo-rule__inline-grid">
          <select
            className="sfo-select"
            value={targetBoardId}
            onChange={(event) => {
              const nextBoardId = event.target.value || undefined;
              if (nextBoardId) onEnsureBoardLists(nextBoardId);
              onUpdate({ targetBoardId: nextBoardId, targetListId: undefined });
            }}
            aria-label="Quadro do acompanhamento"
          >
            <option value="">Escolha o quadro</option>
            {boards.map((board) => (
              <option key={board.id} value={board.id}>
                {board.name}
              </option>
            ))}
          </select>
          <select
            className="sfo-select"
            value={action.targetListId ?? ''}
            onChange={(event) => onUpdate({ targetListId: event.target.value || undefined })}
            disabled={!targetBoardId}
            aria-label="Lista do acompanhamento"
          >
            <option value="">Escolha a lista</option>
            {targetLists.map((list) => (
              <option key={list.id} value={list.id}>
                {list.name}
              </option>
            ))}
          </select>
        </div>
        <input
          className="sfo-input"
          value={action.text ?? ''}
          onChange={(event) => onUpdate({ text: event.target.value }, true)}
          maxLength={1000}
          placeholder="Ex.: Acompanhar: {titulo}"
          aria-label="Título do cartão de acompanhamento"
        />
        <div className="sfo-rule__date-options">
          <label className="sfo-rule__days">
            <span>Prazo em</span>
            <input
              className="sfo-input"
              type="number"
              min={-MAX_DATE_OFFSET_DAYS}
              max={MAX_DATE_OFFSET_DAYS}
              step={1}
              value={action.days ?? ''}
              onChange={(event) =>
                onUpdate({
                  days: Number.isFinite(event.target.valueAsNumber)
                    ? Math.trunc(event.target.valueAsNumber)
                    : undefined,
                })
              }
              placeholder="—"
              aria-label="Prazo em dias para o acompanhamento"
            />
            <span>{action.businessDays ? 'dias úteis' : 'dias'}</span>
          </label>
          <label className="sfo-checkbox">
            <input
              type="checkbox"
              checked={action.businessDays === true}
              onChange={(event) => onUpdate({ businessDays: event.target.checked })}
            />
            dias úteis
          </label>
          <input
            className="sfo-input sfo-rule__time"
            type="time"
            value={action.time ?? ''}
            onChange={(event) => onUpdate({ time: event.target.value || undefined })}
            aria-label="Horário do prazo do acompanhamento"
          />
          <label className="sfo-checkbox">
            <input
              type="checkbox"
              checked={action.cloneCard === true}
              onChange={(event) => onUpdate({ cloneCard: event.target.checked })}
            />
            clonar cartão atual
          </label>
          <label className="sfo-checkbox">
            <input
              type="checkbox"
              checked={action.keepSeiLinks !== false}
              onChange={(event) => onUpdate({ keepSeiLinks: event.target.checked })}
            />
            manter vínculo SEI
          </label>
        </div>
      </div>
    );
  }

  if (action.type === 'applyChecklist') {
    const resolvedTemplate =
      checklistTemplates.find((template) => template.id === action.templateId) ??
      (action.templateName
        ? checklistTemplates.find(
            (template) =>
              template.name.trim().toLocaleLowerCase('pt-BR') ===
              action.templateName?.trim().toLocaleLowerCase('pt-BR'),
          )
        : undefined);
    return (
      <>
        <select
          className="sfo-select"
          value={resolvedTemplate?.id ?? ''}
          onChange={(event) => {
            const template = checklistTemplates.find((item) => item.id === event.target.value);
            onUpdate({
              templateId: event.target.value || undefined,
              templateName: template?.name,
            });
          }}
          aria-label="Modelo de checklist"
        >
          <option value="">Escolha o modelo</option>
          {checklistTemplates.map((template) => (
            <option key={template.id} value={template.id}>
              {template.name} ({template.items.length})
            </option>
          ))}
        </select>
        {(action.templateId || action.templateName) && !resolvedTemplate && (
          <span className="sfo-hint sfo-hint--warning">
            O modelo {action.templateName ? `“${action.templateName}” ` : ''}
            não está neste navegador. Sincronize ou escolha outro.
          </span>
        )}
      </>
    );
  }

  return null;
}
