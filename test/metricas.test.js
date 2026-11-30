import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  variacaoPct, resumoLeituras, estatisticasPreco, medias7d, faixasPreco, desatualizado, horaBR,
} from '../lib/metricas.js';

const AGORA = Date.parse('2026-11-30T12:00:00Z');
const l = (horasAtras, main, sub, price = null) => ({
  recorded_at: new Date(AGORA - horasAtras * 3600e3).toISOString(),
  main_rank: main, sub_rank: sub, price,
});

test('variacaoPct', () => {
  assert.equal(variacaoPct(110, 100), 10);
  assert.equal(variacaoPct(90, 100), -10);
  assert.equal(variacaoPct(0, 100), null);
  assert.equal(variacaoPct(100, 0), null);
  assert.equal(variacaoPct(100, null), null);
});

test('resumoLeituras vazio', () => {
  assert.deepEqual(resumoLeituras([], AGORA),
    { atual: null, anterior: null, variacao_pct: null, tendencia_3d: null, sem_rank: false });
});

test('resumoLeituras fora de ordem', () => {
  const r = resumoLeituras([l(48, 1, 120), l(1, 1, 100), l(80, 1, 130), l(24, 1, 110)], AGORA);
  assert.equal(r.atual.sub_rank, 100);
  assert.equal(r.anterior.sub_rank, 110);
  assert.equal(r.tendencia_3d, 'melhorou');
});

test('resumoLeituras sem rank', () => {
  const r = resumoLeituras([l(1, 1, 0), l(24, 1, 110)], AGORA);
  assert.equal(r.sem_rank, true);
  assert.equal(r.variacao_pct, null);
});

test('estatisticasPreco', () => {
  const r = estatisticasPreco([l(1, 1, 1, null), l(2, 1, 1, '39.90'), l(3, 1, 1, 35), l(4, 1, 1, 42)]);
  assert.equal(r.minimo.price, 35);
  assert.equal(r.maximo.price, 42);
  assert.equal(r.atual.price, 39.9);
});

test('medias7d', () => {
  const r = medias7d([l(1, 1, 100), l(48, 1, 200), l(240, 1, 300), l(72, 1, 0)], AGORA);
  assert.deepEqual(r, { media_7d: 150, media_7d_anterior: 300, variacao_pct: -50 });
});

test('faixasPreco', () => {
  assert.deepEqual(faixasPreco([l(1, 1, 1, 31), l(2, 1, 1, 33), l(3, 1, 1, 36), l(4, 1, 1, 37)]), []);
  const r = faixasPreco([l(1, 1, 100, 31), l(2, 1, 200, 33), l(3, 1, 50, 36), l(4, 1, 70, 36), l(5, 1, 90, 39)]);
  assert.equal(r.length, 2);
  assert.deepEqual(r[0], { faixa: 'R$ 30–35', min: 30, max: 35, bsr_medio: 150, leituras: 2, melhor: false });
  assert.deepEqual(r[1], { faixa: 'R$ 35–40', min: 35, max: 40, bsr_medio: 70, leituras: 3, melhor: true });
});

test('desatualizado', () => {
  assert.equal(desatualizado(l(23, 1, 1).recorded_at, AGORA), false);
  assert.equal(desatualizado(l(24, 1, 1).recorded_at, AGORA), true);
  assert.equal(desatualizado(null, AGORA), true);
});

test('horaBR', () => {
  assert.equal(horaBR('2026-11-30T12:00:00Z'), '2026-11-30T09:00:00-03:00');
});

test('faixasPreco: leitura na borda máxima entra em uma faixa', () => {
  const r = faixasPreco([l(1, 1, 1, 31), l(2, 1, 1, 33), l(3, 1, 1, 36), l(4, 1, 1, 38), l(5, 1, 1, 40)]);
  assert.equal(r.reduce((a, f) => a + f.leituras, 0), 5);
});
