export interface ChangelogEntry {
  version: string;
  date: string;
  title: string;
  items: string[];
}

export const CHANGELOG_ENTRIES: ChangelogEntry[] = [
  {
    version: '1.9.1',
    date: '2026-12-29',
    title: 'Estabilidade, desempenho e melhorias no Painel',
    items: [
      'Sincronização mais rápida com fila global, cache diferencial e carregamento instantâneo (SWR).',
      'Automações v2 com novos gatilhos (reaberto, etiqueta, checklist concluído, prazo próximo/atrasado), condições por marcador e atribuição do SEI e histórico de desfazer.',
      'Importação em massa de processos do SEI para criar cartões no Trello com prévia e filtros.',
      'Botão de copiar número do processo ao lado do protocolo e botão de excluir movido para o lado direito.',
      'Colunas recolhíveis e paginação gradual (Mostrar mais) no Kanban.',
      'Filtros por atribuição e marcador do SEI no Painel e regras automáticas colapsáveis em Opções.',
    ],
  },
  {
    version: '1.9.0',
    date: '2026-11-20',
    title: 'Experiência refinada no SEI e no Painel',
    items: [
      'Editor de descrição com Markdown seguro e barra de formatação compartilhada.',
      'Criação de listas, renomeação inline e arrastar cartões entre colunas no Kanban.',
      'Suporte aprimorado a cartões espelhados e cores personalizadas por quadro.',
    ],
  },
  {
    version: '1.8.2',
    date: '2026-10-15',
    title: 'Compatibilidade e sincronização',
    items: [
      'Sincronização de configurações e regras entre navegadores usando o próprio Trello.',
      'Ajustes de compatibilidade para Firefox ESR 115 e tema escuro independente no SEI.',
    ],
  },
];

function parseVersionParts(version: string): number[] {
  const cleaned = version.trim().replace(/^v/i, '').split(/[-+]/)[0] ?? '';
  if (!cleaned) return [];
  return cleaned.split('.').map((part) => {
    const value = Number.parseInt(part, 10);
    return Number.isFinite(value) && value >= 0 ? value : 0;
  });
}

export function compareVersions(a: string, b: string): number {
  const partsA = parseVersionParts(a);
  const partsB = parseVersionParts(b);
  const length = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < length; i += 1) {
    const valueA = partsA[i] ?? 0;
    const valueB = partsB[i] ?? 0;
    if (valueA !== valueB) return valueA > valueB ? 1 : -1;
  }
  return 0;
}

export function getChangelogForVersion(version: string): ChangelogEntry | null {
  const normalized = version.trim().replace(/^v/i, '');
  return CHANGELOG_ENTRIES.find((entry) => entry.version === normalized) ?? null;
}

export function getRecentChangelog(limit = 3): ChangelogEntry[] {
  return CHANGELOG_ENTRIES.slice(0, Math.max(1, limit));
}
