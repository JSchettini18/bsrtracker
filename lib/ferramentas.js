// Servidor MCP com as 4 ferramentas somente leitura do bsrtracker.
// `sb` = client do Supabase do usuário (RLS vale); um servidor por requisição.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { listarProdutos, detalheProduto, historico, alertas, normalizarAsin } from './dados.js';

const CONVENCOES = 'Somente leitura. Rank menor = melhor; sub_rank 0 = "Sem rank" (sem rank/stockout, '
  + 'fora de médias e variações); variacao_pct positivo = piorou, null quando falta leitura. '
  + 'Datas em America/Sao_Paulo (-03:00); preço em R$ (null sem leitura de preço).';

const SO_LEITURA = { readOnlyHint: true };

const texto = (dado) => ({ content: [{ type: 'text', text: JSON.stringify(dado) }] });
const erro = (msg) => ({ isError: true, content: [{ type: 'text', text: msg }] });

// Executa a consulta; null = ASIN não encontrado; exceção = isError com a mensagem.
function executar(ferramenta, fn, asin) {
  return async (args) => {
    try {
      const dado = await fn(args);
      if (dado === null) return erro(`ASIN não encontrado: ${normalizarAsin(asin(args))}`);
      return texto(dado);
    } catch (err) {
      console.error('[mcp]', ferramenta, err);
      return erro(err?.message || String(err));
    }
  };
}

const dias = (padrao) => z.number().int().min(1).max(365).default(padrao);

export function criarServidor(sb) {
  const server = new McpServer({ name: 'bsrtracker', version: '1.0.0' });

  server.registerTool('listar_produtos', {
    title: 'Listar produtos',
    description: 'Lista os produtos próprios (como o Dashboard): categoria, leitura atual e anterior '
      + '(main_rank, sub_rank, price), variação % do sub_rank, tendência de 3 dias (melhorou/piorou/estavel, '
      + 'limiar ±5%), flag sem_rank e concorrentes ativos. Considera leituras dos últimos 30 dias. '
      + 'Ordem: melhor sub_rank primeiro. `busca` filtra por nome ou ASIN. ' + CONVENCOES,
    inputSchema: { busca: z.string().optional().describe('Texto para filtrar por nome ou ASIN') },
    annotations: SO_LEITURA,
  }, executar('listar_produtos', ({ busca }) => listarProdutos(sb, { busca }), () => ''));

  server.registerTool('detalhe_produto', {
    title: 'Detalhe do produto',
    description: 'Detalhe de um produto próprio (como a página do produto): leitura atual e anterior, '
      + 'preço atual/mínimo/máximo com data, média do sub_rank nos últimos 7 dias contra os 7 anteriores, '
      + 'faixas de preço de R$ 5 com BSR médio (a partir de 5 leituras) e concorrentes com a última leitura '
      + '(desatualizado = última leitura com 24h ou mais). ' + CONVENCOES,
    inputSchema: { asin: z.string().describe('ASIN do produto próprio') },
    annotations: SO_LEITURA,
  }, executar('detalhe_produto', ({ asin }) => detalheProduto(sb, asin), ({ asin }) => asin));

  server.registerTool('historico', {
    title: 'Histórico de leituras',
    description: 'Leituras cruas (recorded_at, main_rank, sub_rank, price) dos últimos `dias` dias, da mais '
      + 'antiga para a mais recente. O ASIN pode ser de produto próprio ou de concorrente; concorrente '
      + 'cadastrado em mais de um produto vem em `series`. Com incluir_concorrentes=true num produto próprio, '
      + 'traz também o histórico de cada concorrente. ' + CONVENCOES,
    inputSchema: {
      asin: z.string().describe('ASIN de produto próprio ou de concorrente'),
      dias: dias(30).describe('Período em dias (1 a 365)'),
      incluir_concorrentes: z.boolean().default(false).describe('Incluir o histórico dos concorrentes'),
    },
    annotations: SO_LEITURA,
  }, executar('historico',
    ({ asin, dias: d, incluir_concorrentes }) => historico(sb, asin, { dias: d, incluirConcorrentes: incluir_concorrentes }),
    ({ asin }) => asin));

  server.registerTool('alertas', {
    title: 'Alertas de BSR',
    description: 'Alertas de variação de rank (asin, product_name, rank_before, rank_after, variation_pct, '
      + 'direction, insight, created_at) dos últimos `dias` dias, mais recentes primeiro. Calculados sobre '
      + 'o main_rank; direction "up" = melhorou. ' + CONVENCOES,
    inputSchema: {
      dias: dias(7).describe('Período em dias (1 a 365)'),
      asin: z.string().optional().describe('Filtrar por ASIN do produto'),
    },
    annotations: SO_LEITURA,
  }, executar('alertas', ({ dias: d, asin }) => alertas(sb, { dias: d, asin }), () => ''));

  return server;
}
