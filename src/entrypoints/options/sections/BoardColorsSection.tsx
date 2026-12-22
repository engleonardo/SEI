import { useEffect, useState } from 'react';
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

function sameColors(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => a[key] === b[key]);
}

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
  const [colors, setColors] = useState<Record<string, string>>(settings.boardColors ?? {});
  const [onCards, setOnCards] = useState(settings.boardColorCards === true);
  const [busy, setBusy] = useState(false);

  const savedColors = settings.boardColors ?? {};
  const savedOnCards = settings.boardColorCards === true;

  useEffect(() => {
    setColors(settings.boardColors ?? {});
    setOnCards(settings.boardColorCards === true);
  }, [settings]);

  const dirty = !sameColors(colors, savedColors) || onCards !== savedOnCards;

  const pickColor = (boardId: string, color: string | null) => {
    setColors((previous) => {
      const next = { ...previous };
      if (color) next[boardId] = color;
      else delete next[boardId];
      return next;
    });
  };

  const saveColors = async () => {
    setBusy(true);
    try {
      await save({ boardColors: colors, boardColorCards: onCards });
      notify({ kind: 'success', text: 'Cores dos quadros salvas.' });
    } catch (cause) {
      notify({ kind: 'error', text: errorMessage(cause) });
    } finally {
      setBusy(false);
    }
  };

  const cancelChanges = () => {
    setColors(savedColors);
    setOnCards(savedOnCards);
  };

  return (
    <SectionCard
      title="Cores dos quadros"
      subtitle="Identifique cada quadro pela cor da bolinha ao lado do nome da lista."
      icon="tag"
      footer={
        <>
          <button
            type="button"
            className="sfo-btn sfo-btn--primary"
            onClick={() => void saveColors()}
            disabled={busy || !dirty}
          >
            {busy ? <Spinner /> : <Icon name="check" size={14} />}
            Salvar cores
          </button>
          {dirty && (
            <button type="button" className="sfo-btn" onClick={cancelChanges} disabled={busy}>
              Cancelar
            </button>
          )}
          <span style={{ flex: 1 }} />
          <span className="sfo-hint">
            {dirty ? 'Há alterações não salvas.' : 'Cores sincronizadas pela sua conta.'}
          </span>
        </>
      }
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
                    disabled={busy}
                    onClick={() => pickColor(board.id, null)}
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
                      disabled={busy}
                      onClick={() => pickColor(board.id, color)}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <label className="sfo-toggle-row">
        <input
          type="checkbox"
          checked={onCards}
          disabled={busy}
          onChange={(event) => setOnCards(event.target.checked)}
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
