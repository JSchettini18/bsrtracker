// Client do Supabase falso para os testes: encadeável, registra as chamadas
// e aplica eq/in/gte/order/range sobre linhas fixas por tabela.
export function sbFalso(tabelas, { erro = null } = {}) {
  const chamadas = [];
  const sb = {
    chamadas,
    from(tabela) {
      const q = { tabela, filtros: [], ordem: null, faixa: null, selecao: null };
      chamadas.push(q);
      const b = {
        select(s) { q.selecao = s; return b; },
        eq(c, v) { q.filtros.push((r) => r[c] === v); return b; },
        in(c, vs) { q.filtros.push((r) => vs.includes(r[c])); return b; },
        gte(c, v) { q.filtros.push((r) => r[c] >= v); return b; },
        order(c, { ascending = true } = {}) { q.ordem = { c, ascending }; return b; },
        range(de, ate) { q.faixa = [de, ate]; return b; },
        then(ok, falha) {
          if (erro) return Promise.resolve({ data: null, error: erro }).then(ok, falha);
          let linhas = (tabelas[tabela] || []).filter((r) => q.filtros.every((f) => f(r)));
          if (q.ordem) {
            const { c, ascending } = q.ordem;
            linhas = [...linhas].sort((a, b2) => (a[c] < b2[c] ? -1 : a[c] > b2[c] ? 1 : 0) * (ascending ? 1 : -1));
          }
          if (q.faixa) linhas = linhas.slice(q.faixa[0], q.faixa[1] + 1);
          return Promise.resolve({ data: linhas, error: null }).then(ok, falha);
        },
      };
      return b;
    },
  };
  return sb;
}
