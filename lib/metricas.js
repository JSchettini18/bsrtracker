// Métricas puras de BSR e preço. Sem I/O, sem dependências.
// `historico` = array de { recorded_at, main_rank, sub_rank, price } em qualquer ordem.
// Rank menor = melhor; variacao_pct positivo = piorou; sub_rank 0 = sem rank.

const HORA = 3600e3;
const DIA = 24 * HORA;

const ts = (l) => Date.parse(l.recorded_at);
// Cópia ordenada da mais recente para a mais antiga.
const maisRecentesPrimeiro = (historico) => [...historico].sort((a, b) => ts(b) - ts(a));

export function variacaoPct(atual, anterior) {
  if (!atual || !anterior) return null;
  return Math.round(((atual - anterior) / anterior) * 100 * 100) / 100;
}

export function resumoLeituras(historico, agora) {
  const ord = maisRecentesPrimeiro(historico);
  const atual = ord[0] ?? null;
  const anterior = ord[1] ?? null;
  const variacao_pct = atual && anterior ? variacaoPct(atual.sub_rank, anterior.sub_rank) : null;

  let tendencia_3d = null;
  if (ord.length >= 3) {
    const velha = ord.find((x) => ts(x) <= agora - 3 * DIA);
    const v = velha ? variacaoPct(atual.sub_rank, velha.sub_rank) : null;
    if (v !== null) tendencia_3d = v < -5 ? 'melhorou' : v > 5 ? 'piorou' : 'estavel';
  }

  return { atual, anterior, variacao_pct, tendencia_3d, sem_rank: atual?.sub_rank === 0 };
}

export function estatisticasPreco(historico) {
  const com = maisRecentesPrimeiro(historico)
    .filter((x) => x.price != null)
    .map((x) => ({ price: Number(x.price), recorded_at: x.recorded_at }));
  if (com.length === 0) return { atual: null, minimo: null, maximo: null };
  let minimo = com[0];
  let maximo = com[0];
  for (const x of com) {
    if (x.price < minimo.price) minimo = x;
    if (x.price > maximo.price) maximo = x;
  }
  return { atual: com[0], minimo, maximo };
}

const media = (xs) => (xs.length ? Math.round(xs.reduce((s, x) => s + x.sub_rank, 0) / xs.length) : null);

export function medias7d(historico, agora) {
  const validas = historico.filter((x) => x.sub_rank > 0);
  const atual = validas.filter((x) => ts(x) >= agora - 7 * DIA && ts(x) <= agora);
  const ant = validas.filter((x) => ts(x) >= agora - 14 * DIA && ts(x) < agora - 7 * DIA);
  const media_7d = media(atual);
  const media_7d_anterior = media(ant);
  return { media_7d, media_7d_anterior, variacao_pct: variacaoPct(media_7d, media_7d_anterior) };
}

export function faixasPreco(historico) {
  const pontos = historico.filter((x) => x.price != null && x.sub_rank > 0);
  if (pontos.length < 5) return [];
  const precos = pontos.map((x) => Number(x.price));
  const minP = Math.floor(Math.min(...precos) / 5) * 5;
  const maxP = Math.floor(Math.max(...precos) / 5) * 5 + 5;
  const faixas = [];
  for (let lo = minP; lo < maxP; lo += 5) {
    const hi = lo + 5;
    const dentro = pontos.filter((x) => Number(x.price) >= lo && Number(x.price) < hi);
    if (dentro.length > 0) {
      faixas.push({
        faixa: `R$ ${lo}–${hi}`, min: lo, max: hi,
        bsr_medio: media(dentro), leituras: dentro.length, melhor: false,
      });
    }
  }
  const melhor = Math.min(...faixas.map((f) => f.bsr_medio));
  for (const f of faixas) f.melhor = f.bsr_medio === melhor;
  return faixas;
}

export function desatualizado(recorded_at, agora) {
  if (!recorded_at) return true;
  return agora - Date.parse(recorded_at) >= DIA;
}

// ISO UTC -> ISO com offset fixo -03:00 (Brasil sem horário de verão desde 2019).
export function horaBR(iso) {
  const d = new Date(Date.parse(iso) - 3 * HORA);
  return d.toISOString().replace(/\.\d{3}Z$/, '').replace('Z', '') + '-03:00';
}
