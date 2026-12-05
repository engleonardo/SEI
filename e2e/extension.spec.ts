import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test } from '@playwright/test';

test.use({ trace: 'off' });
test.describe.configure({ mode: 'serial' });

const EXTENSION_SOURCE = join(process.cwd(), '.output', 'chrome-mv3');

test('extensão carrega, injeta no SEI e abre opções/dashboard', async () => {
  const source = EXTENSION_SOURCE;
  const extensionDir = mkdtempSync(join(tmpdir(), 'sei-flow-ext-'));
  const profileDir = mkdtempSync(join(tmpdir(), 'sei-flow-profile-'));
  cpSync(source, extensionDir, { recursive: true });

  const manifestPath = join(extensionDir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    host_permissions?: string[];
    action?: { default_popup?: string };
  };
  expect(manifest.action?.default_popup).toBeUndefined();
  manifest.host_permissions = [...(manifest.host_permissions ?? []), 'http://sei.test/*'];
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  const context = await chromium.launchPersistentContext(profileDir, {
    headless: false,
    args: [
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`,
    ],
    viewport: { width: 1280, height: 900 },
  });

  try {
    let worker = context.serviceWorkers()[0];
    if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 20_000 });
    const extensionId = new URL(worker.url()).host;

    // O onInstalled abre a página de opções; esperamos ela terminar antes de abrir a aba do SEI.
    await new Promise((resolve) => setTimeout(resolve, 1200));

    await worker.evaluate(async (value) => {
      await chrome.storage.local.set({ 'sei-flow:settings:v1': value });
    }, {
      appKey: '',
      appToken: '',
      defaultBoardId: '',
      defaultBoardName: '',
      defaultListId: '',
      defaultListName: '',
      activatedOrigins: ['http://sei.test'],
      allSites: false,
      autoSeiHosts: false,
      theme: 'light',
      compact: true,
      autoRefreshMinutes: 0,
    });

    const html = readFileSync(join(process.cwd(), 'src', 'test', 'fixtures', 'sei-list-v4.html'), 'utf8');
    await context.route('http://sei.test/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }),
    );

    const page = await context.newPage();
    await page.goto('http://sei.test/sei/controlador.php?acao=procedimento_controlar');

    // O script é injetado pelo background via scripting.executeScript.
    await expect(page.locator('.sf-toolbar__brand img').first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByRole('button', { name: 'Abrir filtros' })).toBeVisible();

    const logo = page.locator('img[src*="icon-128.png"]').first();
    await expect(logo).toBeVisible();
    expect(await logo.evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);

    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options.html`);
    await expect(options.getByRole('heading', { level: 1, name: /^Conexão$/ })).toBeVisible();
    await expect(options.getByRole('button', { name: /Dashboard/ })).toBeVisible();
    const optionsLogo = options.locator('img[src*="icon-128.png"]').first();
    await expect(optionsLogo).toBeVisible();
    expect(await optionsLogo.evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);

    await options.getByRole('button', { name: 'Regras', exact: true }).click();
    await expect(
      options.getByRole('heading', { level: 2, name: 'Regras automáticas' }),
    ).toBeVisible();
    await expect(options.getByText('Adicionar condição').first()).toBeVisible();
    await options.getByText('Adicionar condição').first().click();
    await options.getByRole('button', { name: 'Com etiquetas' }).click();
    await expect(
      options.getByRole('button', { name: 'Remover condição com etiquetas' }).first(),
    ).toBeVisible();
    await expect(
      options.getByRole('heading', { level: 2, name: 'Modelos de checklist' }),
    ).toBeVisible();

    const dashboard = await context.newPage();
    await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
    await expect(dashboard.getByRole('heading', { name: /Painel SEI Flow/ })).toBeVisible();
    await expect(dashboard.getByText('Gestão eficiente de processos, prazos, etiquetas e cartões.')).toBeVisible();
    await expect(dashboard.getByText('Conecte sua conta do Trello.')).toBeVisible();
    await expect(dashboard.getByRole('button', { name: 'Conectar com Trello' })).toBeVisible();
    await expect(dashboard.getByRole('button', { name: 'Novo cartão' })).toHaveCount(0);
    await expect(dashboard.getByText('Desenvolvido por Engenheiro Leonardo Almeida de Oliveira')).toBeVisible();

    // Abrir o painel de novo reaproveita a aba existente em vez de criar outra.
    const dashboardsBefore = context
      .pages()
      .filter((item) => item.url().includes('/dashboard.html')).length;
    await options.evaluate(async () => {
      await chrome.runtime.sendMessage({ rpc: 'dashboard:open', payload: null });
      await chrome.runtime.sendMessage({ rpc: 'dashboard:open', payload: null });
    });
    await new Promise((resolve) => setTimeout(resolve, 900));
    const dashboardsAfter = context
      .pages()
      .filter((item) => item.url().includes('/dashboard.html')).length;
    expect(dashboardsAfter).toBe(dashboardsBefore);
  } finally {
    await context.close();
    rmSync(extensionDir, { recursive: true, force: true });
    rmSync(profileDir, { recursive: true, force: true });
  }
});
