// Consultas do MCP ao Supabase (somente leitura). Recebem o client do usuário
// (`clienteDoUsuario`), então o RLS vale. Espelham Dashboard.tsx e ProductDetail.tsx,
// com as regras de api/lib/metricas.js (variação com leitura ausente/zero = null).
import { createClient } from '@supabase/supabase-js';
import {
  resumoLeituras, estatisticasPreco, medias7d, faixasPreco, desatualizado, horaBR,
} from './metricas.js';
import { getCategoryName } from './categoryMap.js';

const DIA = 24 * 3600e3;
const COLUNAS_LEITURA = 'main_rank, sub_rank, price, recorded_at';

export function clienteDoUsuario(token) {
  return createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY,
    {
      global: { headers: { Authorization: 'Bearer ' + token } },
      auth: { persistSession: false, autoRefreshToken: false },
    },
  );
}

// PostgREST corta em 1000 linhas: pede faixas até vir uma página incompleta.
export async function buscarTodas(montar, pagina = 1000) {
  const todas = [];
  for (let de = 0; ; de += pagina) {
    const { data, error } = await montar(de, de + pagina - 1);
    if (error) throw new Error(error.message || String(error));
    const linhas = data || [];
    todas.push(...linhas);
    if (linhas.length < pagina) return todas;
  }
}

async function consultar(query) {
  const { data, error } = await query;
  if (error) throw new Error(error.message || String(error));
  return data || [];
}

export function normalizarAsin(s) {
  return String(s ?? '').trim().toUpperCase();
}

const desdeISO = (dias, agora) => new Date(agora - dias * DIA).toISOString();

// Leitura de saída: campos crus do banco, data em -03:00, preço numérico ou null.
function formatarLeitura(l) {
  if (!l) return null;
  return {
    recorded_at: horaBR(l.recorded_at),
    main_rank: l.main_rank,
    sub_rank: l.sub_rank,
    price: l.price != null ? Number(l.price) : null,
  };
}

const formatarPonto = (p) => (p ? { price: p.price, recorded_at: horaBR(p.recorded_at) } : null);

function resumoProduto(produto, leituras, agora) {
  const r = resumoLeituras(leituras, agora);
  return {
    asin: produto.asin,
    nome: produto.name,
    categoria: getCategoryName(produto.main_category),
    subcategoria: getCategoryName(produto.sub_category),
    atual: formatarLeitura(r.atual),
    anterior: formatarLeitura(r.anterior),
    variacao_pct: r.variacao_pct,
    tendencia_3d: r.tendencia_3d,
    sem_rank: r.sem_rank,
  };
}

function historicoProduto(sb, asin, desde) {
  return buscarTodas((de, ate) => {
    let q = sb.from('bsr_history').select(COLUNAS_LEITURA).eq('asin', asin);
    if (desde) q = q.gte('recorded_at', desde);
    return q.order('recorded_at', { ascending: true }).range(de, ate);
  });
}

function historicoConcorrente(sb, competitorId, desde) {
  return buscarTodas((de, ate) => {
    let q = sb.from('competitor_history').select(COLUNAS_LEITURA).eq('competitor_id', competitorId);
    if (desde) q = q.gte('recorded_at', desde);
    return q.order('recorded_at', { ascending: true }).range(de, ate);
  });
}

export async function listarProdutos(sb, { busca } = {}) {
  const agora = Date.now();
  const desde = desdeISO(30, agora);
  const [produtos, leituras, concorrentes] = await Promise.all([
    buscarTodas((de, ate) => sb.from('products')
      .select('asin, name, main_category, sub_category, created_at')
      .order('created_at', { ascending: false }).range(de, ate)),
    buscarTodas((de, ate) => sb.from('bsr_history')
      .select(`asin, ${COLUNAS_LEITURA}`)
      .gte('recorded_at', desde)
      .order('recorded_at', { ascending: true }).range(de, ate)),
    buscarTodas((de, ate) => sb.from('competitors')
      .select('parent_asin').eq('active', true).range(de, ate)),
  ]);

  const porAsin = new Map();
  for (const l of leituras) {
    if (!porAsin.has(l.asin)) porAsin.set(l.asin, []);
    porAsin.get(l.asin).push(l);
  }
  const ativos = new Map();
  for (const c of concorrentes) ativos.set(c.parent_asin, (ativos.get(c.parent_asin) || 0) + 1);

  const termo = (busca || '').trim().toLowerCase();
  const filtrados = termo
    ? produtos.filter((p) => (p.name || '').toLowerCase().includes(termo) || p.asin.toLowerCase().includes(termo))
    : produtos;

  const itens = filtrados.map((p) => ({
    ...resumoProduto(p, porAsin.get(p.asin) || [], agora),
    concorrentes_ativos: ativos.get(p.asin) || 0,
  }));
  // Melhor sub_rank atual primeiro; "Sem rank" e sem leitura no fim (sort estável).
  const chave = (x) => x.atual?.sub_rank || Infinity;
  return itens.sort((a, b) => (chave(a) === chave(b) ? 0 : chave(a) - chave(b)));
}

export async function detalheProduto(sb, asinBruto) {
  const asin = normalizarAsin(asinBruto);
  const agora = Date.now();
  const [produto] = await consultar(sb.from('products')
    .select('asin, name, main_category, sub_category').eq('asin', asin));
  if (!produto) return null;

  const [leituras, concorrentes] = await Promise.all([
    historicoProduto(sb, asin, null),
    consultar(sb.from('competitors')
      .select('id, competitor_asin, name, active, created_at')
      .eq('parent_asin', asin).order('created_at', { ascending: false })),
  ]);

  const ultimas = await Promise.all(concorrentes.map((c) => consultar(sb.from('competitor_history')
    .select(COLUNAS_LEITURA).eq('competitor_id', c.id)
    .order('recorded_at', { ascending: false }).range(0, 0))));

  const preco = estatisticasPreco(leituras);
  return {
    ...resumoProduto(produto, leituras, agora),
    preco: { atual: formatarPonto(preco.atual), minimo: formatarPonto(preco.minimo), maximo: formatarPonto(preco.maximo) },
    medias: medias7d(leituras, agora),
    faixas_preco: faixasPreco(leituras),
    concorrentes: concorrentes.map((c, i) => {
      const ultima = ultimas[i][0] ?? null;
      return {
        asin: c.competitor_asin,
        nome: c.name,
        ativo: c.active,
        atual: formatarLeitura(ultima),
        desatualizado: desatualizado(ultima?.recorded_at, agora),
      };
    }),
  };
}

export async function historico(sb, asinBruto, { dias = 30, incluirConcorrentes = false } = {}) {
  const asin = normalizarAsin(asinBruto);
  const desde = desdeISO(dias, Date.now());

  const [produto] = await consultar(sb.from('products').select('asin, name').eq('asin', asin));
  if (produto) {
    const leituras = (await historicoProduto(sb, asin, desde)).map(formatarLeitura);
    const saida = { asin, tipo: 'produto', nome: produto.name, leituras };
    if (incluirConcorrentes) {
      const concorrentes = await consultar(sb.from('competitors')
        .select('id, competitor_asin, name, active, created_at')
        .eq('parent_asin', asin).order('created_at', { ascending: false }));
      saida.concorrentes = await Promise.all(concorrentes.map(async (c) => ({
        asin: c.competitor_asin,
        nome: c.name,
        ativo: c.active,
        leituras: (await historicoConcorrente(sb, c.id, desde)).map(formatarLeitura),
      })));
    }
    return saida;
  }

  const cadastros = await consultar(sb.from('competitors')
    .select('id, parent_asin, name, active').eq('competitor_asin', asin));
  if (cadastros.length === 0) return null;

  const series = await Promise.all(cadastros.map(async (c) => ({
    parent_asin: c.parent_asin,
    nome: c.name,
    ativo: c.active,
    leituras: (await historicoConcorrente(sb, c.id, desde)).map(formatarLeitura),
  })));
  if (series.length === 1) {
    const [s] = series;
    return { asin, tipo: 'concorrente', parent_asin: s.parent_asin, nome: s.nome, ativo: s.ativo, leituras: s.leituras };
  }
  return { asin, tipo: 'concorrente', series };
}

export async function alertas(sb, { dias = 7, asin } = {}) {
  const desde = desdeISO(dias, Date.now());
  const filtro = asin ? normalizarAsin(asin) : null;
  const linhas = await buscarTodas((de, ate) => {
    let q = sb.from('alerts')
      .select('asin, product_name, rank_before, rank_after, variation_pct, direction, insight, created_at')
      .gte('created_at', desde);
    if (filtro) q = q.eq('asin', filtro);
    return q.order('created_at', { ascending: false }).range(de, ate);
  });
  return linhas.map((a) => ({
    ...a,
    variation_pct: a.variation_pct != null ? Number(a.variation_pct) : null,
    created_at: horaBR(a.created_at),
  }));
}
