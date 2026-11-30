import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { criarServidor } from '../api/lib/ferramentas.js';
import { sbFalso } from './sbFalso.js';

async function conectar(sb) {
  const server = criarServidor(sb);
  const client = new Client({ name: 'teste', version: '1.0.0' });
  const [ladoCliente, ladoServidor] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(ladoServidor), client.connect(ladoCliente)]);
  return client;
}

const vazio = () => sbFalso({ products: [], bsr_history: [], competitors: [], competitor_history: [], alerts: [] });

test('listTools: exatamente as 4 ferramentas, todas readOnly', async () => {
  const client = await conectar(vazio());
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['alertas', 'detalhe_produto', 'historico', 'listar_produtos']);
  for (const t of tools) assert.equal(t.annotations?.readOnlyHint, true, t.name);
});

test('detalhe_produto com ASIN inexistente: isError e ASIN normalizado', async () => {
  const client = await conectar(vazio());
  const r = await client.callTool({ name: 'detalhe_produto', arguments: { asin: ' b0naoexiste ' } });
  assert.equal(r.isError, true);
  assert.equal(r.content[0].text, 'ASIN não encontrado: B0NAOEXISTE');
});

test('historico com dias fora do intervalo: erro de validação', async () => {
  const client = await conectar(vazio());
  for (const dias of [0, -1, 10000, 1.5]) {
    const r = await client.callTool({ name: 'historico', arguments: { asin: 'B0X', dias } });
    assert.equal(r.isError, true, `dias=${dias}`);
    assert.match(r.content[0].text, /Input validation error/);
  }
});

test('listar_produtos devolve JSON em texto', async () => {
  const sb = sbFalso({
    products: [{ id: 'p1', asin: 'B0PROD', name: 'Pote', main_category: '', sub_category: '', created_at: new Date().toISOString() }],
    bsr_history: [], competitors: [],
  });
  const client = await conectar(sb);
  const r = await client.callTool({ name: 'listar_produtos', arguments: {} });
  assert.equal(r.isError, undefined);
  const dado = JSON.parse(r.content[0].text);
  assert.equal(dado[0].asin, 'B0PROD');
});

test('erro do Supabase vira isError com a mensagem', async () => {
  const client = await conectar(sbFalso({}, { erro: { message: 'falha rls' } }));
  const erroOriginal = console.error;
  console.error = () => {};
  try {
    const r = await client.callTool({ name: 'alertas', arguments: {} });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /falha rls/);
  } finally {
    console.error = erroOriginal;
  }
});
