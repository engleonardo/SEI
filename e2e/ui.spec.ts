import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const PROCESS = '11111.111111/2024-11';
const OTHER = '22222.222222/2025-12';

const card = {
  id: 'card-1',
  name: 'Cartão vinculado',
  desc: `SEI ${PROCESS}\nDescrição do cartão`,
  description: 'Descrição do cartão',
  shortUrl: 'https://trello.com/c/1',
  due: null,
  dueComplete: false,
  idBoard: 'board-1',
  idList: 'list-1',
  idChecklists: [],
  labels: [{ id: 'label-1', name: 'Urgente', color: 'red' }],
  board: { id: 'board-1', name: 'Contratos' },
  list: { id: 'list-1', name: 'Em análise' },
  links: [PROCESS],
  hasChecklist: false,
  lastActivity: '2026-10-25T12:00:00.000Z',
};

const freeCard = {
  ...card,
  id: 'card-2',
  name: 'Cartão livre',
  desc: 'Ainda sem vínculo',
  description: 'Ainda sem vínculo',
  links: [],
};

const settings = {
  appKey: 'key',
  appToken: 'token',
  defaultBoardId: 'board-1',
  defaultBoardName: 'Contratos',
  defaultListId: 'list-1',
  defaultListName: 'Em análise',
  activatedOrigins: [],
  allSites: false,
  autoSeiHosts: false,
  theme: 'light',
  compact: true,
  autoRefreshMinutes: 0,
};

const scriptPath = join(process.cwd(), '.output', 'chrome-mv3', 'sei-inject.js');
const iconDataUrl = `data:image/png;base64,${readFileSync(
  join(process.cwd(), 'public', 'icon-128.png'),
).toString('base64')}`;

async function stubExtension(page: Page, theme: 'light' | 'dark' = 'light') {
  await page.addInitScript(
    ({ cardData, freeCardData, settingsData, iconUrl }) => {
      const ok = (data: unknown) => Promise.resolve({ ok: true, data });
      const withCallback = <T>(value: T | Promise<T>, callback?: (result: T) => void) => {
        if (typeof callback === 'function') {
          void Promise.resolve(value).then(callback);
          return undefined;
        }
        return Promise.resolve(value);
      };
      const storageGet = (_keys?: unknown, callback?: (result: Record<string, unknown>) => void) =>
        withCallback({ 'sei-flow:settings:v1': settingsData }, callback);
      // Stub mínimo da API de extensão para executar o script real fora do Chrome.
      (window as unknown as { chrome: unknown }).chrome = {
        runtime: {
          id: 'test-extension',
          getURL: (path: string) => (path.endsWith('icon-128.png') ? iconUrl : path),
          sendMessage: (
            message: {
              rpc: string;
              payload?: { processNumber?: string; cardIds?: string[]; processNumbers?: string[] };
            },
            callback?: (response: unknown) => void,
          ) => {
            let response: Promise<unknown>;
            switch (message.rpc) {
              case 'settings:get':
                response = ok(settingsData);
                break;
              case 'trello:all-linked-cards':
                response = ok([cardData]);
                break;
              case 'trello:cards-for-process':
                response = ok(
                  [cardData].filter((item) => item.links.includes(message.payload?.processNumber ?? '')),
                );
                break;
              case 'trello:boards':
                response = ok([
                  { id: 'board-1', name: 'Contratos' },
                  { id: 'board-2', name: 'Outro quadro' },
                ]);
                break;
              case 'trello:lists':
                response = ok([{ id: 'list-1', name: 'Em análise' }]);
                break;
              case 'trello:board-cards':
                response = ok([freeCardData, cardData]);
                break;
              case 'trello:board-labels':
                response = ok([
                  { id: 'label-red', name: 'Urgente', color: 'red' },
                  { id: 'label-light', name: 'Equipe', color: 'green_light' },
                ]);
                break;
              case 'trello:create-label':
                response = ok({ id: 'label-new', name: 'Nova', color: 'blue' });
                break;
              case 'trello:link-cards':
                response = ok(
                  (message.payload?.cardIds ?? []).map((cardId) => {
                    const found = [cardData, freeCardData].find((item) => item.id === cardId);
                    return { cardId, status: 'linked', card: found };
                  }),
                );
                break;
              case 'trello:link-cards-bulk':
                response = ok(
                  (message.payload?.cardIds ?? []).map((cardId) => {
                    const found = [cardData, freeCardData].find((item) => item.id === cardId);
                    return { cardId, status: 'linked', card: found };
                  }),
                );
                break;
              case 'trello:create-card':
                response = ok({ ...freeCardData, id: 'card-new', name: 'Novo cartão criado' });
                break;
              case 'processes:upsert':
                response = ok({ updated: 1, total: 3 });
                break;
              case 'processes:list':
                response = ok([]);
                break;
              default:
                response = ok(null);
            }
            return withCallback(response, callback);
          },
          openOptionsPage: () => Promise.resolve(),
          getManifest: () => ({ version: '0.1.0' }),
        },
        storage: {
          local: {
            get: storageGet,
            set: (_items: unknown, callback?: () => void) => withCallback(undefined, callback),
            remove: (_keys: unknown, callback?: () => void) => withCallback(undefined, callback),
          },
          sync: { get: storageGet },
        },
        permissions: {
          request: () => Promise.resolve(true),
          contains: () => Promise.resolve(true),
          remove: () => Promise.resolve(true),
        },
        tabs: { query: () => Promise.resolve([]) },
      };
    },
    { cardData: card, freeCardData: freeCard, settingsData: { ...settings, theme }, iconUrl: iconDataUrl },
  );
}

async function openFixture(page: Page, fixture: string, url: string) {
  const html = readFileSync(join(process.cwd(), 'src', 'test', 'fixtures', fixture), 'utf8');
  await page.route('http://sei.test/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }),
  );
  await page.goto(url);
  await page.addScriptTag({ path: scriptPath });
}

test.beforeEach(async ({ page }) => {
  await stubExtension(page);
});

test('lista de processos mostra o cartão vinculado e o botão de ações', async ({ page }) => {
  await openFixture(
    page,
    'sei-list-v4.html',
    'http://sei.test/sei/controlador.php?acao=procedimento_controlar',
  );

  await expect(page.getByText('Cartão vinculado')).toBeVisible();
  await expect(page.getByRole('button', { name: /Abrir ações do processo/ }).first()).toBeVisible();
  // A ação fica imediatamente após o link do processo, não ao lado das etiquetas.
  expect(
    await page.evaluate(() => {
      const anchor = document.querySelector<HTMLAnchorElement>(
        'a[href*="id_procedimento=1"]',
      );
      const next = anchor?.nextElementSibling as HTMLElement | null;
      return Boolean(next?.hasAttribute('data-sei-flow'));
    }),
  ).toBe(true);
  await expect(page.locator('.sf-card--highlight')).toHaveCount(1);
  await expect(page.getByText('+ Cartão')).toHaveCount(0);
  await expect(page.locator('.sf-toolbar__brand img').first()).toBeVisible();
  await expect(page.locator('.sf-toolbar__meta')).toHaveCount(0);
  await expect(page.getByText('(usuario.exemplo)')).toBeVisible();
  await expect(page.locator('.sf-detail-strip')).toHaveCount(1);
  const centered = await page
    .locator('.sf-card--compact')
    .first()
    .evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const strip = element.closest('.sf-detail-strip')?.getBoundingClientRect();
      if (!strip) return false;
      return Math.abs(rect.left + rect.width / 2 - (strip.left + strip.width / 2)) < 2;
    });
  expect(centered).toBe(true);

  // Etiqueta do cartão é clicável e filtra a lista, como no painel.
  const labelChip = page.locator('.sf-label-chip--button').filter({ hasText: 'Urgente' }).first();
  await expect(labelChip).toHaveAttribute('aria-pressed', 'false');
  await labelChip.click();
  await expect(labelChip).toHaveAttribute('aria-pressed', 'true');
  await labelChip.click();
  await expect(labelChip).toHaveAttribute('aria-pressed', 'false');
});

test('quadro/lista abre seletor inline, sem popup', async ({ page }) => {
  await openFixture(
    page,
    'sei-list-v4.html',
    'http://sei.test/sei/controlador.php?acao=procedimento_controlar',
  );

  await page.getByTitle('Mover cartão').first().click();
  await expect(page.getByText('Mover cartão').first()).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByLabel('Quadro', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Lista', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancelar' }).click();
});

test('edição de descrição abre um editor WYSIWYG', async ({ page }) => {
  await openFixture(
    page,
    'sei-list-v4.html',
    'http://sei.test/sei/controlador.php?acao=procedimento_controlar',
  );

  await page.getByText('Descrição do cartão').click();
  const editor = page.getByRole('textbox', { name: 'Descrição do cartão' });
  await expect(editor).toBeVisible();
  expect(await editor.evaluate((element) => element.clientHeight)).toBeGreaterThan(100);

  // A barra aplica negrito no texto selecionado (execCommand no Shadow DOM).
  await editor.click();
  await page.keyboard.press('Control+A');
  await page.getByRole('button', { name: 'Negrito' }).click();
  const html = await editor.evaluate((element) => element.innerHTML);
  expect(html.toLowerCase()).toMatch(/<(strong|b)>/);

  // O link usa a seleção salva antes de abrir o campo de URL.
  await editor.click();
  await page.keyboard.press('Control+A');
  await page.getByRole('button', { name: 'Inserir link' }).click();
  await page.getByLabel('URL do link').fill('https://trello.com');
  await page.getByRole('button', { name: 'Aplicar' }).click();
  const linked = await editor.evaluate((element) => element.innerHTML);
  expect(linked).toMatch(/href="https:\/\/trello\.com\/?"/);
});

test('processo aberto mostra o painel completo', async ({ page }) => {
  await openFixture(
    page,
    'sei-content-v4.html',
    'http://sei.test/sei/controlador.php?acao=procedimento_trabalhar',
  );

  await expect(page.getByText('SEI Flow')).toHaveCount(0);
  await expect(page.getByText('1 cartão')).toHaveCount(0);
  await expect(page.getByText('Cartão vinculado')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Novo cartão' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Vincular cartões' })).toBeVisible();
  await expect(page.locator('.sf-process-panel .sf-markdown--roomy').first()).toBeVisible();

  // Desvincular/excluir ficam numa linha própria, alinhados à direita.
  const processActions = page.locator('.sf-process-panel .sf-card__footer-actions').first();
  const processDanger = page.locator('.sf-process-panel .sf-card__footer-danger-row').first();
  const processDeleteBtn = processDanger.getByRole('button', { name: 'Excluir cartão' });
  await expect(processDanger).toBeVisible();
  const actionsBox = await processActions.boundingBox();
  const dangerBox = await processDanger.boundingBox();
  const deleteBtnBox = await processDeleteBtn.boundingBox();
  expect(Boolean(actionsBox && dangerBox && dangerBox.y > actionsBox.y + 2)).toBe(true);
  expect(
    Boolean(
      actionsBox &&
        dangerBox &&
        deleteBtnBox &&
        deleteBtnBox.x > actionsBox.x + 8 &&
        deleteBtnBox.x + deleteBtnBox.width >= dangerBox.x + dangerBox.width - 8,
    ),
  ).toBe(true);

  // Etiqueta clicável aplica filtro dentro do painel do processo.
  const chip = page.locator('.sf-label-chip--button').first();
  await chip.click();
  await expect(page.locator('.sf-label-filter')).toBeVisible();
  await page.locator('.sf-label-filter').getByRole('button', { name: 'Limpar' }).click();
  await expect(page.locator('.sf-label-filter')).toHaveCount(0);
});

test('diálogo de novo cartão abre com o destino padrão', async ({ page }) => {
  await openFixture(
    page,
    'sei-content-v4.html',
    'http://sei.test/sei/controlador.php?acao=procedimento_visualizar',
  );
  await page.getByRole('button', { name: 'Novo cartão' }).click();

  await expect(page.getByText('Novo cartão no Trello')).toBeVisible();
  await expect(page.getByRole('dialog').getByLabel('Nome')).toHaveValue(PROCESS);
  await expect(page.getByRole('dialog').getByLabel('Quadro')).toHaveValue('board-1');
  await expect(page.getByRole('dialog').getByLabel('Lista', { exact: true })).toHaveValue('list-1');
  await expect(page.getByRole('dialog').getByLabel('Início (opcional)')).toHaveValue('');
  await expect(page.getByRole('dialog').getByLabel('Término (opcional)')).toHaveValue('');
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Nova etiqueta' })).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('button', { name: /Urgente/ })).toBeVisible();
});

test('diálogo de novo cartão permite editar a descrição em etapas', async ({ page }) => {
  await openFixture(
    page,
    'sei-content-v4.html',
    'http://sei.test/sei/controlador.php?acao=procedimento_visualizar',
  );
  await page.getByRole('button', { name: 'Novo cartão' }).click();

  const editor = page.getByRole('dialog').getByRole('textbox', { name: 'Descrição do cartão' });
  await editor.click();
  await page.keyboard.type('Primeira linha');
  await page.getByRole('dialog').getByRole('button', { name: 'Negrito' }).click();
  await editor.click();
  await page.keyboard.type(' editada');

  await expect(editor).toContainText('Primeira linha editada');

  await page.keyboard.press('Control+A');
  await page.keyboard.type('Substituída');
  await expect(editor).toHaveText('Substituída');
});

test('diálogo de vínculo lista cartões do quadro e permite seleção múltipla', async ({ page }) => {
  await openFixture(
    page,
    'sei-content-v4.html',
    'http://sei.test/sei/controlador.php?acao=procedimento_visualizar',
  );
  await page.getByRole('button', { name: 'Vincular cartões' }).click();

  await expect(page.getByText('Vincular cartões existentes')).toBeVisible();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Cartão livre')).toBeVisible();
  await page.getByLabel('Somente cartões sem vínculo SEI').uncheck();
  await expect(dialog.getByText('Cartão vinculado').first()).toBeVisible();
  await dialog
    .locator('label.sf-link-item')
    .filter({ hasText: 'Cartão livre' })
    .getByRole('checkbox')
    .check();
  await expect(page.getByRole('button', { name: /Vincular \(1\)/ })).toBeVisible();
});

test('filtros: busca com foco estável, cores do Trello e quadro/lista separados', async ({ page }) => {
  await openFixture(
    page,
    'sei-list-v4.html',
    'http://sei.test/sei/controlador.php?acao=procedimento_controlar',
  );

  await page.getByRole('button', { name: 'Abrir filtros' }).click();
  const dialog = page.getByRole('dialog');
  const search = dialog.getByLabel('Buscar processo ou cartão');
  await search.click();
  await search.pressSequentially('11111', { delay: 40 });
  await expect(search).toHaveValue('11111');
  await expect(dialog).toBeVisible();
  await search.fill('');

  const labelChip = dialog.locator('.sf-label-chip').filter({ hasText: 'Urgente' });
  await expect(labelChip).toBeVisible();
  expect(await labelChip.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(
    'rgb(248, 113, 104)',
  );

  await dialog.getByRole('button', { name: 'Contratos' }).click();
  await expect(dialog.getByRole('button', { name: 'Em análise' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Em análise' }).click();
  await page.getByRole('button', { name: 'Aplicar' }).click();

  await expect(page.getByText('Filtros ativos:')).toBeVisible();
  await expect(page.getByText('Contratos').first()).toBeVisible();
});

test('filtro sem cartão esconde processos que já têm cartão', async ({ page }) => {
  await openFixture(
    page,
    'sei-list-v4.html',
    'http://sei.test/sei/controlador.php?acao=procedimento_controlar',
  );

  await page.getByRole('button', { name: 'Abrir filtros' }).click();
  await page.getByRole('button', { name: 'Sem cartão' }).click();
  await page.getByRole('button', { name: 'Aplicar' }).click();

  await expect(page.getByText('Cartão vinculado')).toBeHidden();
  await expect(page.getByText(OTHER)).toBeVisible();
});

test('filtro com cartão mostra a contagem e esconde processos sem cartão', async ({ page }) => {
  await openFixture(
    page,
    'sei-list-v4.html',
    'http://sei.test/sei/controlador.php?acao=procedimento_controlar',
  );

  await page.getByRole('button', { name: 'Com cartão' }).click();

  await expect(page.getByText('1 de 3 processos · 1 cartão')).toBeVisible();
  await expect(page.getByText('Cartão vinculado')).toBeVisible();
  await expect(page.getByText(OTHER)).toBeHidden();
});

test('atalho / foca a busca da barra', async ({ page }) => {
  await openFixture(
    page,
    'sei-list-v4.html',
    'http://sei.test/sei/controlador.php?acao=procedimento_controlar',
  );

  await page.keyboard.press('/');
  const search = page.getByLabel('Buscar processo ou cartão');
  expect(
    await search.evaluate(
      (element) => (element.getRootNode() as Document | ShadowRoot).activeElement === element,
    ),
  ).toBe(true);
});

test('lote reconhece processos e lista cartões do quadro', async ({ page }) => {
  await openFixture(
    page,
    'sei-list-v4.html',
    'http://sei.test/sei/controlador.php?acao=procedimento_controlar',
  );

  await page.getByRole('button', { name: 'Vincular cartões a vários processos' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Vincular cartões a vários processos')).toBeVisible();
  await dialog.getByLabel('Processos de destino').fill(`${PROCESS}\n${OTHER}\n33333.333333/2026-01`);
  await expect(dialog.getByText('3 processo(s) válido(s) reconhecido(s).')).toBeVisible();
  await expect(dialog.getByText('Cartão livre')).toBeVisible();
});

test('modo escuro escurece só os cartões e mantém o SEI claro', async ({ page }) => {
  await stubExtension(page, 'dark');
  await openFixture(
    page,
    'sei-list-v4.html',
    'http://sei.test/sei/controlador.php?acao=procedimento_controlar',
  );

  await expect(page.getByText('Cartão vinculado')).toBeVisible();
  const row = page.locator('tr').filter({ hasText: PROCESS }).first();
  const cellBackground = await row
    .locator('td')
    .first()
    .evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(cellBackground).not.toBe('rgb(42, 46, 53)');
  expect(await page.locator('html').getAttribute('data-sf-theme')).toBeNull();

  const cardBackground = await page
    .locator('.sf-card')
    .first()
    .evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(cardBackground).toBe('rgb(59, 35, 35)');

  const cardCellBackground = await page
    .locator('.sf-card')
    .first()
    .evaluate((element) => {
      const host = (element.getRootNode() as ShadowRoot).host as HTMLElement | undefined;
      const cell = host?.closest('td');
      return cell ? getComputedStyle(cell).backgroundColor : null;
    });
  expect(cardCellBackground).not.toBe('rgb(28, 31, 36)');

  // As ações ficam sobre a tabela clara do SEI e não podem herdar o texto
  // apagado do tema escuro.
  const actionColors = await page.locator('.sf-row-action').evaluateAll((elements) =>
    elements.map((element) => getComputedStyle(element).color),
  );
  expect(actionColors).toContain('rgb(180, 35, 24)');
  expect(actionColors).toContain('rgb(63, 80, 105)');
});

test('ações sobre a página do SEI ficam legíveis no tema escuro', async ({ page }) => {
  await stubExtension(page, 'dark');
  await openFixture(
    page,
    'sei-content-v4.html',
    'http://sei.test/sei/controlador.php?acao=procedimento_trabalhar',
  );

  await expect(page.getByText('Cartão vinculado')).toBeVisible();
  const plus = page.getByRole('button', { name: 'Novo cartão' });
  const style = await plus.evaluate((element) => {
    const computed = getComputedStyle(element);
    return { color: computed.color, background: computed.backgroundColor };
  });
  expect(style.color).toBe('rgb(63, 80, 105)');
  expect(style.background).toBe('rgb(255, 255, 255)');
});
