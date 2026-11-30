import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buscarTodas, normalizarAsin, listarProdutos, detalheProduto, historico, alertas,
} from '../api/lib/dados.js';
import { sbFalso } from './sbFalso.js';

const HORA = 3600e3;
const agoraISO = (horasAtras) => new Date(Date.now() - horasAtras * HORA).toISOString();
const leitura = (asin, horasAtras, sub, price = null) =>
  ({ asin, main_rank: 1000, sub_rank: sub, price, recorded_at: agoraISO(horasAtras) });

test('buscarTodas pagina de 1000 em 1000', async () => {
  const linhas = Array.from({ length: 2500 }, (_, i) => ({ i }));
  const faixas = [];
  const r = await buscarTodas(async (de, ate) => {
    faixas.push([de, ate]);
    return { data: linhas.slice(de, ate + 1), error: null };
  });
  assert.deepEqual(faixas, [[0, 999], [1000, 1999], [2000, 2999]]);
  assert.equal(r.length, 2500);
});

test('buscarTodas lança no erro', async () => {
  await assert.rejects(
    buscarTodas(async () => ({ data: null, error: { message: 'boom' } })),
    /boom/,
  );
});

test('normalizarAsin', () => {
  assert.equal(normalizarAsin(' b0abc12345 '), 'B0ABC12345');
});

test('detalheProduto inexistente devolve null', async () => {
  const sb = sbFalso({ products: [], bsr_history: [], competitors: [] });
  assert.equal(await detalheProduto(sb, 'b0inexiste'), null);
});

test('detalheProduto normaliza ASIN e monta concorrentes', async () => {
  const sb = sbFalso({
    products: [{ id: 'p1', asin: 'B0PROD', name: 'Pote', main_category: 'kitchen_display_on_website', sub_category: '999', created_at: agoraISO(500) }],
    bsr_history: [leitura('B0PROD', 30, 120, '39.90'), leitura('B0PROD', 1, 100, 35)],
    competitors: [{ id: 'c1', parent_asin: 'B0PROD', competitor_asin: 'B0CONC', name: 'Rival', active: true, created_at: agoraISO(400) }],
    competitor_history: [{ competitor_id: 'c1', main_rank: 5, sub_rank: 50, price: '20.00', recorded_at: agoraISO(48) }],
  });
  const d = await detalheProduto(sb, ' b0prod ');
  assert.equal(d.asin, 'B0PROD');
  assert.equal(d.categoria, 'Cozinha');
  assert.equal(d.subcategoria, '999');
  assert.equal(d.atual.sub_rank, 100);
  assert.equal(d.atual.price, 35);
  assert.match(d.atual.recorded_at, /-03:00$/);
  assert.equal(d.anterior.price, 39.9);
  assert.equal(d.variacao_pct, -16.67);
  assert.equal(d.preco.maximo.price, 39.9);
  assert.equal(d.concorrentes.length, 1);
  assert.equal(d.concorrentes[0].asin, 'B0CONC');
  assert.equal(d.concorrentes[0].atual.price, 20);
  assert.equal(d.concorrentes[0].desatualizado, true);
});

test('historico de concorrente em dois produtos devolve series', async () => {
  const sb = sbFalso({
    products: [],
    competitors: [
      { id: 'c1', parent_asin: 'B0P1', competitor_asin: 'B0CONC', name: 'Rival', active: true },
      { id: 'c2', parent_asin: 'B0P2', competitor_asin: 'B0CONC', name: 'Rival', active: false },
    ],
    competitor_history: [
      { competitor_id: 'c1', main_rank: 5, sub_rank: 50, price: null, recorded_at: agoraISO(2) },
      { competitor_id: 'c2', main_rank: 6, sub_rank: 60, price: 10, recorded_at: agoraISO(3) },
      { competitor_id: 'c2', main_rank: 6, sub_rank: 60, price: 10, recorded_at: agoraISO(24 * 40) },
    ],
  });
  const h = await historico(sb, 'b0conc', { dias: 30 });
  assert.equal(h.tipo, 'concorrente');
  assert.equal(h.series.length, 2);
  assert.equal(h.leituras, undefined);
  const p2 = h.series.find((s) => s.parent_asin === 'B0P2');
  assert.equal(p2.leituras.length, 1);
});

test('historico de ASIN desconhecido devolve null', async () => {
  const sb = sbFalso({ products: [], competitors: [] });
  assert.equal(await historico(sb, 'B0NADA', { dias: 30 }), null);
});

test('historico de produto com concorrentes', async () => {
  const sb = sbFalso({
    products: [{ id: 'p1', asin: 'B0PROD', name: 'Pote' }],
    bsr_history: [leitura('B0PROD', 1, 100), leitura('B0PROD', 24 * 40, 90), leitura('B0OUTRO', 1, 5)],
    competitors: [{ id: 'c1', parent_asin: 'B0PROD', competitor_asin: 'B0CONC', name: 'Rival', active: true }],
    competitor_history: [{ competitor_id: 'c1', main_rank: 5, sub_rank: 50, price: null, recorded_at: agoraISO(2) }],
  });
  const h = await historico(sb, 'B0PROD', { dias: 30, incluirConcorrentes: true });
  assert.equal(h.tipo, 'produto');
  assert.equal(h.leituras.length, 1);
  assert.deepEqual(Object.keys(h.leituras[0]).sort(), ['main_rank', 'price', 'recorded_at', 'sub_rank']);
  assert.equal(h.concorrentes.length, 1);
  assert.equal(h.concorrentes[0].leituras.length, 1);
});

test('listarProdutos: sem leitura vai para o fim, busca filtra', async () => {
  const sb = sbFalso({
    products: [
      { id: 'p0', asin: 'B0NOVO', name: 'Novo', main_category: null, sub_category: null, created_at: agoraISO(1) },
      { id: 'p1', asin: 'B0RUIM', name: 'Ruim', main_category: '', sub_category: '', created_at: agoraISO(10) },
      { id: 'p2', asin: 'B0BOM', name: 'Bom', main_category: '', sub_category: '', created_at: agoraISO(20) },
      { id: 'p3', asin: 'B0SEM', name: 'Sem', main_category: '', sub_category: '', created_at: agoraISO(30) },
    ],
    bsr_history: [
      leitura('B0RUIM', 1, 500), leitura('B0BOM', 1, 10), leitura('B0BOM', 25, 20), leitura('B0SEM', 1, 0),
    ],
    competitors: [
      { id: 'c1', parent_asin: 'B0BOM', competitor_asin: 'B0X', active: true },
      { id: 'c2', parent_asin: 'B0BOM', competitor_asin: 'B0Y', active: false },
    ],
  });
  const r = await listarProdutos(sb, {});
  assert.deepEqual(r.map((x) => x.asin), ['B0BOM', 'B0RUIM', 'B0NOVO', 'B0SEM']);
  const novo = r.find((x) => x.asin === 'B0NOVO');
  assert.equal(novo.atual, null);
  assert.equal(novo.sem_rank, false);
  assert.equal(novo.categoria, 'N/A');
  const bom = r[0];
  assert.equal(bom.variacao_pct, -50);
  assert.equal(bom.concorrentes_ativos, 1);
  assert.equal(r.find((x) => x.asin === 'B0SEM').sem_rank, true);

  const f = await listarProdutos(sb, { busca: 'bo' });
  assert.deepEqual(f.map((x) => x.asin), ['B0BOM']);
});

test('alertas: filtro por ASIN, mais recentes primeiro, datas em -03:00', async () => {
  const a = (asin, h) => ({ asin, product_name: 'X', rank_before: 10, rank_after: 12, variation_pct: '20.00', direction: 'down', insight: 'i', created_at: agoraISO(h) });
  const sb = sbFalso({ alerts: [a('B0A', 5), a('B0A', 1), a('B0B', 2), a('B0A', 24 * 10)] });
  const r = await alertas(sb, { dias: 7, asin: ' b0a ' });
  assert.equal(r.length, 2);
  assert.ok(Date.parse(r[0].created_at) > Date.parse(r[1].created_at));
  assert.match(r[0].created_at, /-03:00$/);
  assert.equal(r[0].variation_pct, 20);
});

test('erro do Supabase propaga', async () => {
  const sb = sbFalso({}, { erro: { message: 'falha rls' } });
  await assert.rejects(listarProdutos(sb, {}), /falha rls/);
});
