import { useState } from 'react';
import type { Settings, TrelloBoard } from '../../../core/domain/types';
import { errorMessage } from '../../../core/messaging/client';
import { Icon } from '../../../ui/icons';
import { SectionCard, Spinner, type Notice } from './shared';

const BOARD_PALETTE = [
  '#2563eb',
  '#0891b2',
  '#0f766e',
  '#16a34a',
  '#65a30d',
  '#d97706',
  '#dc2626',
  '#db2777',
  '#7c3aed',
  '#475569',
];

export function BoardColorsSection({
  settings,
  boards,
  save,
  notify,
}: {
  settings: Settings;
  boards: TrelloBoard[];
  save: (patch: Partial<Settings>) => Promise<Settings>;
  notify: (notice: Notice) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const colors = settings.boardColors ?? {};

  const changeColor = async (boardId: string, color: string | null) => {
    setBusy(boardId);
    try {
      const next = { ...colors };
      if (color) next[boardId] = color;
      else delete next[boardId];
      await save({ boardColors: next });
      notify({ kind: 'success', text: color ? 'Cor do quadro salva.' : 'Cor do quadro removida.' });
    } catch (cause) {
      notify({ kind: 'error', text: errorMessage(cause) });
    } finally {
      setBusy(null);
    }
  };

  const toggleCards = async (value: boolean) => {
    setBusy('cards');
    try {
      await save({ boardColorCards: value });
      notify({
        kind: 'success',
        text: value
          ? 'Cores dos quadros aplicadas também aos cartões.'
          : 'Cores dos quadros restritas à bolinha da lista.',
      });
    } catch (cause) {
      notify({ kind: 'error', text: errorMessage(cause) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <SectionCard
      title="Cores dos quadros"
      subtitle="Identifique cada quadro pela cor da bolinha ao lado do nome da lista."
      icon="tag"
    >
      <p className="sfo-hint" style={{ margin: 0 }}>
        As cores acompanham a sua conta e chegam aos outros navegadores pela sincronização do SEI Flow.
        Ajudam a não misturar listas de quadros diferentes no dashboard.
      </p>

      {boards.length === 0 ? (
        <p className="sfo-hint" style={{ margin: 0 }}>
          Nenhum quadro carregado ainda. Conecte o Trello e atualize os quadros em Conexão.
        </p>
      ) : (
        <div className="sfo-board-colors">
          {boards.map((board) => {
            const selected = colors[board.id];
            return (
              <div key={board.id} className="sfo-board-color-row">
                <span className="sfo-board-color-row__name" title={board.name}>
                  {board.name}
                </span>
                <div
                  className="sfo-swatches"
                  role="group"
                  aria-label={`Cor do quadro ${board.name}`}
                >
                  <button
                    type="button"
                    className={`sfo-swatch sfo-swatch--none${!selected ? ' is-active' : ''}`}
                    title="Sem cor"
                    aria-label={`Sem cor para ${board.name}`}
                    aria-pressed={!selected}
                    disabled={busy === board.id}
                    onClick={() => void changeColor(board.id, null)}
                  >
                    <Icon name="close" size={11} />
                  </button>
                  {BOARD_PALETTE.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className={`sfo-swatch${selected === color ? ' is-active' : ''}`}
                      style={{ background: color }}
                      title={color}
                      aria-label={`${color} para ${board.name}`}
                      aria-pressed={selected === color}
                      disabled={busy === board.id}
                      onClick={() => void changeColor(board.id, color)}
                    />
                  ))}
                  {busy === board.id && <Spinner />}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <label className="sfo-toggle-row">
        <input
          type="checkbox"
          checked={settings.boardColorCards === true}
          disabled={busy === 'cards'}
          onChange={(event) => void toggleCards(event.target.checked)}
        />
        <span className="sfo-toggle-row__body">
          <span className="sfo-toggle-row__title">Aplicar a cor do quadro também aos cartões</span>
          <span className="sfo-toggle-row__text">
            Além da bolinha da lista, os cartões ganham faixa na cor do quadro no dashboard, no painel do
            SEI e na lista de processos.
          </span>
        </span>
      </label>
    </SectionCard>
  );
}
