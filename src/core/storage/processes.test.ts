import { beforeEach, describe, expect, it } from 'vitest';
import { browser } from 'wxt/browser';
import { getProcessCatalog, listProcessRecords, markSeiRulesHandled, upsertProcessRecords } from './processes';
import { applySeenProcesses, getSeenProcesses, mergeSeenProcesses } from './processes';

const PROCESS = '11111.111111/2024-11';
const OTHER = '22222.222222/2025-12';

beforeEach(async () => {
  await browser.storage.local.clear();
});

describe('catálogo de processos do SEI', () => {
  it('grava e mescla metadados sem perder campos já conhecidos', async () => {
    await upsertProcessRecords([
      {
        number: PROCESS,
        specification: 'Aquisição de material',
        processType: 'Processo Administrativo',
        url: 'http://sei.test/sei/controlador.php?acao=procedimento_trabalhar&id_procedimento=1',
        origin: 'http://sei.test',
        unread: true,
      },
    ]);

    let catalog = await getProcessCatalog();
    expect(catalog[PROCESS]).toMatchObject({
      number: PROCESS,
      specification: 'Aquisição de material',
      processType: 'Processo Administrativo',
      origin: 'http://sei.test',
      unread: true,
    });

    await upsertProcessRecords([{ number: PROCESS, unread: false }]);
    catalog = await getProcessCatalog();
    expect(catalog[PROCESS]).toMatchObject({
      specification: 'Aquisição de material',
      processType: 'Processo Administrativo',
      unread: false,
    });
  });

  it('ignora números inválidos e URLs que não são http(s)', async () => {
    const result = await upsertProcessRecords([
      { number: 'abc', specification: 'Inválido' },
      { number: OTHER, url: 'javascript:alert(1)', origin: 'http://sei.test' },
    ]);
    expect(result.total).toBe(1);
    const records = await listProcessRecords();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      number: OTHER,
      url: '',
      origin: 'http://sei.test',
      unread: false,
    });
  });

  it('não regrava quando nada mudou', async () => {
    const input = {
      number: PROCESS,
      specification: 'Aquisição',
      processType: 'Processo Administrativo',
      url: 'http://sei.test/x',
      origin: 'http://sei.test',
      unread: true,
    };
    expect((await upsertProcessRecords([input])).updated).toBe(1);
    expect((await upsertProcessRecords([input])).updated).toBe(0);
  });

  it('sinaliza novidade só na transição para não lido', async () => {
    expect((await upsertProcessRecords([{ number: PROCESS, unread: false }])).unread).toEqual([]);
    expect((await upsertProcessRecords([{ number: PROCESS, unread: true }])).unread).toEqual([
      PROCESS,
    ]);
    expect((await upsertProcessRecords([{ number: PROCESS, unread: true }])).unread).toEqual([]);
  });

  it('mantém a novidade pendente até as regras serem avaliadas', async () => {
    const first = await upsertProcessRecords([{ number: PROCESS, unread: true }]);
    expect(first.pending).toEqual([PROCESS]);

    await markSeiRulesHandled([PROCESS]);
    let catalog = await getProcessCatalog();
    expect(catalog[PROCESS]).toMatchObject({ unread: true, seiRuleHandled: true });

    const handled = await upsertProcessRecords([{ number: PROCESS, unread: true }]);
    expect(handled.pending).toEqual([]);

    // Uma novidade nova reabre a avaliação uma única vez.
    await upsertProcessRecords([{ number: PROCESS, unread: false }]);
    const next = await upsertProcessRecords([{ number: PROCESS, unread: true }]);
    expect(next.pending).toEqual([PROCESS]);
    catalog = await getProcessCatalog();
    expect(catalog[PROCESS]).toMatchObject({ unread: true, seiRuleHandled: false });
  });

  it('preserva novidade quando o upsert não informa unread', async () => {
    await upsertProcessRecords([{ number: PROCESS, unread: true }]);
    await upsertProcessRecords([{ number: PROCESS, url: 'http://sei.test/processo' }]);
    const catalog = await getProcessCatalog();
    expect(catalog[PROCESS]?.unread).toBe(true);
    expect(catalog[PROCESS]?.url).toBe('http://sei.test/processo');
  });

  it('separa a ciência do usuário da novidade real do SEI', async () => {
    await upsertProcessRecords([{ number: PROCESS, unread: true }]);

    const ack = await upsertProcessRecords([{ number: PROCESS, acknowledged: true }]);
    expect(ack.unread).toEqual([]);
    let catalog = await getProcessCatalog();
    expect(catalog[PROCESS]).toMatchObject({ unread: true, acknowledged: true });

    await upsertProcessRecords([{ number: PROCESS, unread: false }]);
    catalog = await getProcessCatalog();
    expect(catalog[PROCESS]).toMatchObject({ unread: false, acknowledged: false });

    const nextUpdate = await upsertProcessRecords([{ number: PROCESS, unread: true }]);
    expect(nextUpdate.unread).toEqual([PROCESS]);
    catalog = await getProcessCatalog();
    expect(catalog[PROCESS]).toMatchObject({ unread: true, acknowledged: false });
  });

  it('registra no mapa de vistos quando a novidade é reconhecida', async () => {
    await upsertProcessRecords([{ number: PROCESS, unread: true }]);
    expect(await getSeenProcesses()).toEqual({});

    await upsertProcessRecords([{ number: PROCESS, acknowledged: true }]);
    const seen = await getSeenProcesses();
    expect(seen[PROCESS]).toBeGreaterThan(0);
  });

  it('aplica a ciência vinda de outro navegador apenas na novidade atual', async () => {
    await upsertProcessRecords([{ number: PROCESS, unread: true }]);
    const since = Date.now();
    const applied = await applySeenProcesses({ [PROCESS]: since + 1_000 });
    expect(applied).toBe(true);
    let catalog = await getProcessCatalog();
    expect(catalog[PROCESS]).toMatchObject({ unread: true, acknowledged: true });

    // O processo é lido no SEI e depois recebe uma novidade nova.
    await upsertProcessRecords([{ number: PROCESS, unread: false }]);
    await upsertProcessRecords([{ number: PROCESS, unread: true }]);

    // Uma ciência antiga não pode esconder a novidade nova.
    const stale = await applySeenProcesses({ [PROCESS]: since - 60_000 });
    expect(stale).toBe(false);
    catalog = await getProcessCatalog();
    expect(catalog[PROCESS]).toMatchObject({ unread: true, acknowledged: false });
  });

  it('une o mapa de vistos mantendo o horário mais recente', async () => {
    await mergeSeenProcesses({ [PROCESS]: 100, [OTHER]: 200 });
    const merged = await mergeSeenProcesses({ [PROCESS]: 300 });
    expect(merged[PROCESS]).toBe(300);
    expect(merged[OTHER]).toBe(200);
  });

  it('persiste responsável e marcadores do SEI sem duplicatas', async () => {
    const first = await upsertProcessRecords([
      {
        number: PROCESS,
        assignee: 'maria.silva',
        markers: ['Prioritário', 'prioritário', 'Licitação'],
      },
    ]);
    expect(first.updated).toBe(1);
    const catalog = await getProcessCatalog();
    expect(catalog[PROCESS]).toMatchObject({
      assignee: 'maria.silva',
      markers: ['Prioritário', 'Licitação'],
    });
  });

  it('sinaliza assignedChanged e markersAdded apenas para processos já conhecidos', async () => {
    const first = await upsertProcessRecords([
      {
        number: PROCESS,
        assignee: 'ana',
        markers: ['Inicial'],
      },
    ]);
    expect(first.assignedChanged).toEqual([]);
    expect(first.markersAdded).toEqual([]);

    const same = await upsertProcessRecords([
      {
        number: PROCESS,
        assignee: 'ana',
        markers: ['inicial'],
      },
    ]);
    expect(same.assignedChanged).toEqual([]);
    expect(same.markersAdded).toEqual([]);

    const updated = await upsertProcessRecords([
      {
        number: PROCESS,
        assignee: 'carlos',
        markers: ['Inicial', 'Urgente'],
      },
    ]);
    expect(updated.assignedChanged).toEqual([PROCESS]);
    expect(updated.markersAdded).toEqual([PROCESS]);

    const withoutNew = await upsertProcessRecords([
      {
        number: PROCESS,
        assignee: 'carlos',
        markers: ['Inicial'],
      },
    ]);
    expect(withoutNew.assignedChanged).toEqual([]);
    expect(withoutNew.markersAdded).toEqual([]);
  });
});
