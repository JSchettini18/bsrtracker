# MCP do BSR Tracker — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Um MCP remoto, somente leitura, em `https://bsrtracker.vercel.app/api/mcp`, com login OAuth pela conta do Supabase de cada usuário, que expõe rank, sub rank e preço dos produtos e concorrentes e os alertas, como o app mostra.

**Architecture:** O Supabase Auth (OAuth 2.1 Server, DCR) é o servidor de autorização; o app ganha a tela `/oauth/consent`. `api/mcp.js` (Vercel Function, JS ESM) valida o JWT pelo JWKS, consulta o PostgREST com o token do próprio usuário (RLS vale) e calcula as métricas num módulo puro (`api/lib/metricas.js`). Um SQL troca a policy `authenticated_all` para negar escrita a tokens com claim `client_id`.

**Tech Stack:** Node 22, Vercel Functions, `@modelcontextprotocol/sdk` 1.x (`McpServer` + `StreamableHTTPServerTransport` sem estado), `zod`, `jose`, `@supabase/supabase-js` 2.101, React 19 + react-router 7, testes com `node --test` (embutido, sem dependência).

**Spec:** `docs/superpowers/specs/2026-11-30-mcp-bsrtracker-design.md`

## Global Constraints

- Tudo em `api/` é JavaScript ESM `.js`; nada de TypeScript em `api/`. `api/lib/` não vira endpoint.
- Somente leitura: nenhuma ferramenta escreve; o banco nega escrita a tokens com `client_id`.
- Nunca usar `SUPABASE_SERVICE_KEY` em `api/mcp.js`: client com anon key + `Authorization: Bearer <token do usuário>`.
- Anon key nas funções: `process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY`.
- Issuer `${SUPABASE_URL}/auth/v1`; JWKS `${SUPABASE_URL}/auth/v1/.well-known/jwks.json`; audience `authenticated`.
- Recurso: `https://bsrtracker.vercel.app/api/mcp`; metadata `https://bsrtracker.vercel.app/.well-known/oauth-protected-resource`.
- Rank menor = melhor. `sub_rank = 0` = "Sem rank": fora das médias, das faixas e das variações (variação vira `null`).
- `variacao_pct` positivo = piorou. Variação com leitura ausente ou zero = `null` (o app devolve 0; o MCP não copia isso).
- Datas devolvidas em `America/Sao_Paulo`, ISO com offset fixo `-03:00` (Brasil sem horário de verão desde 2019).
- Campos crus mantêm o nome do banco (`asin`, `main_rank`, `sub_rank`, `price`, `recorded_at`); campos calculados em pt-BR.
- ASIN de entrada: `trim().toUpperCase()`.
- Mensagens ao usuário em pt-BR.
- Commits só com o OK do João (regra global); os passos de commit abaixo assumem esse OK.

## Review Focus

1. ASIN digitado em minúsculas ou com espaço → normalizado, encontra o produto (teste na Task 4).
2. ASIN que não é nem produto nem concorrente → resultado de ferramenta com `isError: true` e "ASIN não encontrado: X", sem 500 (Task 4).
3. Produto recém-cadastrado sem nenhuma leitura → `atual: null`, métricas `null`, sem exceção (Task 1).
4. Token expirado ou de outro projeto → `401` com `WWW-Authenticate`, nunca 500, para o cliente renovar o token (Task 3).
5. `dias` fora do intervalo (0, negativo, 10000) → rejeitado pelo schema (`int`, 1–365) com erro de validação legível (Task 4).

---

### Task 1: Módulo de métricas puro

**Files:**
- Create: `api/lib/metricas.js`
- Create: `test/metricas.test.js`
- Modify: `package.json` (script `"test": "node --test test/"`)

**Interfaces:**
- Produces (todas puras; `historico` = array de `{recorded_at, main_rank, sub_rank, price}` em **qualquer** ordem; `agora` = `Date.now()` injetável):
  - `variacaoPct(atual: number|null, anterior: number|null) -> number|null` — `null` se algum for `null`/0; senão `((atual-anterior)/anterior)*100` arredondado a 2 casas.
  - `resumoLeituras(historico, agora) -> { atual, anterior, variacao_pct, tendencia_3d, sem_rank }` — `atual`/`anterior` = leituras mais recente e segunda mais recente (ou `null`); `variacao_pct` sobre `sub_rank`; `tendencia_3d`: com ≥ 3 leituras, pega a mais recente com `recorded_at <= agora-3d`, `v = variacaoPct(atual.sub_rank, velha.sub_rank)`; `v < -5` → `'melhorou'`, `v > 5` → `'piorou'`, senão `'estavel'`; `null` se faltar dado ou `v` for `null`; `sem_rank = atual?.sub_rank === 0`.
  - `estatisticasPreco(historico) -> { atual, minimo, maximo }` — cada um `{price, recorded_at}` ou `null`; ignora `price == null`; `price` como `Number`.
  - `medias7d(historico, agora) -> { media_7d, media_7d_anterior, variacao_pct }` — médias de `sub_rank > 0` em `[agora-7d, agora]` e `[agora-14d, agora-7d)`, `Math.round`; `variacao_pct = variacaoPct(media_7d, media_7d_anterior)`.
  - `faixasPreco(historico) -> Array<{ faixa, min, max, bsr_medio, leituras, melhor }>` — regra do `ProductDetail.tsx:201-217`: só leituras com `price != null && sub_rank > 0`; menos de 5 → `[]`; faixas de R$ 5 de `floor(min/5)*5` até `ceil(max/5)*5`, `[lo, hi)`, só faixas com leitura; `faixa = "R$ lo–hi"`; `melhor = true` na(s) de menor `bsr_medio`.
  - `desatualizado(recorded_at: string|null, agora) -> boolean` — `true` se ≥ 24h ou `null`.
  - `horaBR(iso: string) -> string` — ex.: `"2026-11-30T12:00:00Z"` → `"2026-11-30T09:00:00-03:00"`.

- [ ] **Step 1: Escrever os testes que falham** em `test/metricas.test.js` (`node:test` + `node:assert/strict`), com `AGORA = Date.parse('2026-11-30T12:00:00Z')` e um helper `l(horasAtras, main, sub, price)`:
  - `variacaoPct(110, 100) === 10`; `variacaoPct(90, 100) === -10`; `variacaoPct(0, 100) === null`; `variacaoPct(100, 0) === null`; `variacaoPct(100, null) === null`.
  - `resumoLeituras([], AGORA)` → `{ atual: null, anterior: null, variacao_pct: null, tendencia_3d: null, sem_rank: false }`.
  - Leituras fora de ordem `[l(48,..,120), l(1,..,100), l(80,..,130), l(24,..,110)]` → `atual.sub_rank === 100`, `anterior.sub_rank === 110`, `tendencia_3d === 'melhorou'` (100 vs 130 = −23%).
  - Atual com `sub_rank 0` → `sem_rank === true`, `variacao_pct === null`.
  - `estatisticasPreco` com preços `[null, '39.90', 35, 42]` → `minimo.price === 35`, `maximo.price === 42`, `atual` = a leitura mais recente com preço.
  - `medias7d`: leituras em 1h, 2d (sub 100 e 200) e 10d (sub 300, mais uma de `sub 0` em 3d) → `{ media_7d: 150, media_7d_anterior: 300, variacao_pct: -50 }`.
  - `faixasPreco` com 4 leituras → `[]`; com 5 leituras em preços 31, 33, 36, 36, 39 e subs 100, 200, 50, 70, 90 → `[{faixa:'R$ 30–35', bsr_medio:150, leituras:2, melhor:false}, {faixa:'R$ 35–40', bsr_medio:70, leituras:3, melhor:true}]`.
  - `desatualizado` com 23h → `false`, 24h → `true`, `null` → `true`.
  - `horaBR('2026-11-30T12:00:00Z') === '2026-11-30T09:00:00-03:00'`.

- [ ] **Step 2: Rodar e ver falhar.** Run: `npm test`. Expected: FAIL (`Cannot find module '../api/lib/metricas.js'`).

- [ ] **Step 3: Implementar `api/lib/metricas.js`** com as assinaturas acima (sem dependências; ordenar cópia por `Date.parse(recorded_at)`).

- [ ] **Step 4: Rodar e ver passar.** Run: `npm test`. Expected: todos PASS.

- [ ] **Step 5: Commit**
```bash
git add api/lib/metricas.js test/metricas.test.js package.json
git commit -m "feat(mcp): métricas de BSR e preço em módulo puro"
```

### Task 2: RLS somente leitura para tokens OAuth

**Files:**
- Create: `sql/2026-11-30_mcp_somente_leitura.sql`

**Interfaces:**
- Produces: em toda tabela do schema `public` que tem a policy `authenticated_all`, as policies `authenticated_select` (`FOR SELECT TO authenticated USING (true)`) e `authenticated_write_app` (uma por comando: `authenticated_insert_app`, `authenticated_update_app`, `authenticated_delete_app`, todas com `(auth.jwt() ->> 'client_id') IS NULL` em `USING` e/ou `WITH CHECK`, conforme o comando).

- [ ] **Step 1: Escrever o SQL** como um bloco `DO $$ ... $$` que percorre `pg_policies WHERE schemaname = 'public' AND policyname = 'authenticated_all'`, e para cada tabela faz `DROP POLICY IF EXISTS` das novas, cria as 4 policies e por fim `DROP POLICY authenticated_all`. Idempotente: rodar de novo não quebra (se `authenticated_all` já não existir, percorrer as tabelas que têm `authenticated_select`). No fim do arquivo, comentado, o SQL de volta (recriar `authenticated_all FOR ALL TO authenticated USING (true) WITH CHECK (true)` e dropar as 4). Primeira linha do arquivo: um `SELECT tablename, policyname, cmd FROM pg_policies WHERE schemaname='public' ORDER BY 1;` comentado para conferir antes e depois.

- [ ] **Step 2: Pedir ao João que rode no SQL Editor do Supabase** e cole o resultado do `SELECT` de conferência. Expected: cada tabela (`products`, `bsr_history`, `alerts`, `competitors`, `competitor_history`, `mineracao_vendedores`, `mineracao_produtos`, e outras que existirem) com 4 policies novas e sem `authenticated_all`.

- [ ] **Step 3: Simular um token OAuth no SQL Editor** (o João roda; nada é gravado por causa do `rollback`):
```sql
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-0000-0000-000000000000","client_id":"teste"}', true);
select count(*) from products;                 -- esperado: > 0 (lê)
update products set name = name returning asin; -- esperado: 0 linhas (não escreve)
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-0000-0000-000000000000"}', true);
update products set name = name returning asin; -- esperado: todas as linhas (sessão do app escreve)
rollback;
```

- [ ] **Step 4: Pedir ao João para conferir o app no navegador:** cadastrar um concorrente de teste num produto, editar o nome de um produto e remover o concorrente. Expected: tudo funciona como antes. Se falhar, rodar o SQL de volta e parar.

- [ ] **Step 5: Commit**
```bash
git add sql/2026-11-30_mcp_somente_leitura.sql
git commit -m "feat(mcp): RLS nega escrita a tokens OAuth (client_id)"
```

### Task 3: Validação do token e metadata OAuth

**Files:**
- Create: `api/lib/oauth.js`
- Create: `api/oauth-protected-resource.js`
- Create: `api/oauth-authorization-server.js`
- Create: `test/oauth.test.js`
- Modify: `vercel.json`
- Modify: `package.json` (dependência `jose` ^6)

**Interfaces:**
- Produces:
  - `RECURSO_URL = 'https://bsrtracker.vercel.app/api/mcp'`, `METADATA_URL = 'https://bsrtracker.vercel.app/.well-known/oauth-protected-resource'`, `issuerSupabase() -> string` (`${SUPABASE_URL}/auth/v1`).
  - `criarVerificador({ jwks, issuer }) -> (authorizationHeader: string|undefined) => Promise<{ token: string, claims: object } | null>` — extrai `Bearer`, `jwtVerify(token, jwks, { issuer, audience: 'authenticated' })`; qualquer erro → `null` (log `console.warn('[mcp] token inválido:', err.code)`).
  - `verificarToken` = `criarVerificador` com `createRemoteJWKSet(new URL(JWKS))` criado uma vez no escopo do módulo.
  - `naoAutorizado(res)` — `401`, header `WWW-Authenticate: Bearer resource_metadata="<METADATA_URL>"`, corpo `{ error: 'unauthorized' }`.
  - `GET /.well-known/oauth-protected-resource` (e `/.well-known/oauth-protected-resource/api/mcp`) → `200` JSON `{ resource: RECURSO_URL, authorization_servers: [issuerSupabase()], bearer_methods_supported: ['header'], resource_name: 'BSR Tracker' }`.
  - `GET /.well-known/oauth-authorization-server` (fallback para clientes que procuram no host do recurso) → repassa o JSON de `${SUPABASE_URL}/.well-known/oauth-authorization-server/auth/v1` com `Cache-Control: public, max-age=3600`; se o Supabase não responder 200, devolve `502` com `{ error: 'authorization server indisponível' }`.
  - Esses dois endpoints são públicos por natureza (metadata OAuth) e **não** chamam `requireCronSecret`.

- [ ] **Step 1: Escrever os testes que falham** em `test/oauth.test.js`: gerar par ES256 com `generateKeyPair('ES256')`, `createLocalJWKSet({ keys: [publicJwk] })`, assinar com `SignJWT`:
  - token válido (`iss` certo, `aud: 'authenticated'`, `exp` futuro, `client_id: 'abc'`) → retorna `claims.client_id === 'abc'` e `token`.
  - header ausente, `'Basic x'`, `'Bearer '` → `null`.
  - `exp` no passado → `null`; `iss` de outro projeto → `null`; `aud: 'anon'` → `null`; assinado com outra chave → `null`.
  - `naoAutorizado` com um `res` falso (`status()`, `setHeader()`, `json()` gravando chamadas) → status 401 e o `WWW-Authenticate` exato.

- [ ] **Step 2: Rodar e ver falhar.** Run: `npm i jose@^6 && npm test`. Expected: FAIL em `test/oauth.test.js` (módulo não existe).

- [ ] **Step 3: Implementar `api/lib/oauth.js`** e os dois endpoints. Em `vercel.json`, antes do rewrite do SPA:
```json
{ "source": "/.well-known/oauth-protected-resource/:path*", "destination": "/api/oauth-protected-resource" },
{ "source": "/.well-known/oauth-protected-resource", "destination": "/api/oauth-protected-resource" },
{ "source": "/.well-known/oauth-authorization-server", "destination": "/api/oauth-authorization-server" },
```
e trocar o rewrite do SPA para `"/((?!api/|\\.well-known/).*)"`.

- [ ] **Step 4: Rodar e ver passar.** Run: `npm test`. Expected: PASS.

- [ ] **Step 5: Conferir as rotas localmente.** Run: `npx vercel dev` e `curl -s localhost:3000/.well-known/oauth-protected-resource` e `curl -s localhost:3000/.well-known/oauth-protected-resource/api/mcp`. Expected: o JSON acima nas duas. (`/.well-known/oauth-authorization-server` só responde depois que o João ligar o OAuth Server; antes disso, 502 com `{ error: 'authorization server indisponível' }` é o esperado.)

- [ ] **Step 6: Commit**
```bash
git add api/lib/oauth.js api/oauth-protected-resource.js api/oauth-authorization-server.js test/oauth.test.js vercel.json package.json package-lock.json
git commit -m "feat(mcp): validação de JWT do Supabase e metadata OAuth"
```

### Task 4: Endpoint MCP e ferramentas

**Files:**
- Create: `api/lib/categoryMap.js` (dados movidos de `src/lib/categoryMap.ts`)
- Modify: `src/lib/categoryMap.ts` (passa a reexportar de `../../api/lib/categoryMap.js`)
- Create: `api/lib/dados.js`
- Create: `api/mcp.js`
- Create: `test/dados.test.js`
- Modify: `package.json` (dependências `@modelcontextprotocol/sdk` ^1.32, `zod` ^3.25)

**Interfaces:**
- Consumes: Task 1 (`resumoLeituras`, `estatisticasPreco`, `medias7d`, `faixasPreco`, `desatualizado`, `horaBR`); Task 3 (`verificarToken`, `naoAutorizado`).
- Produces:
  - `api/lib/categoryMap.js`: `export const categoryMap`, `export function getCategoryName(id) -> string` (mesmo comportamento: `null` → `'N/A'`, não mapeado → id cru). O `.ts` reexporta os dois; o app não muda.
  - `clienteDoUsuario(token: string) -> SupabaseClient` — anon key + `global.headers.Authorization`, `auth: { persistSession: false, autoRefreshToken: false }`.
  - `buscarTodas(montar: (de: number, ate: number) => PromiseLike<{data, error}>, pagina = 1000) -> Promise<any[]>` — chama `montar(0, 999)`, `montar(1000, 1999)`… até vir menos que `pagina`; `error` → lança.
  - `normalizarAsin(s: string) -> string` — `trim().toUpperCase()`.
  - `listarProdutos(sb, { busca? }) -> Promise<Array<{ asin, nome, categoria, subcategoria, atual, anterior, variacao_pct, tendencia_3d, sem_rank, concorrentes_ativos }>>` — `bsr_history` dos últimos 30 dias de todos os produtos (via `buscarTodas`, ordenado por `recorded_at`), agrupado por `product_id`; `busca` filtra nome/ASIN sem diferenciar maiúsculas; ordem: melhor `sub_rank` atual primeiro, "Sem rank" e sem leitura no fim.
  - `detalheProduto(sb, asin) -> Promise<{ asin, nome, categoria, subcategoria, atual, anterior, variacao_pct, tendencia_3d, sem_rank, preco: {atual, minimo, maximo}, medias: {media_7d, media_7d_anterior, variacao_pct}, faixas_preco, concorrentes: Array<{ asin, nome, ativo, atual, desatualizado }> } | null>` — histórico completo do produto (paginado); concorrentes por `parent_asin` com a última leitura de `competitor_history`.
  - `historico(sb, asin, { dias, incluirConcorrentes }) -> Promise<{ asin, tipo: 'produto'|'concorrente', leituras, concorrentes? } | null>` — procura em `products.asin`, depois em `competitors.competitor_asin`; para concorrente cadastrado em mais de um produto, devolve `series: [{ parent_asin, nome, leituras }]` em vez de `leituras`.
  - `alertas(sb, { dias, asin? }) -> Promise<Array<{ asin, product_name, rank_before, rank_after, variation_pct, direction, insight, created_at }>>` — mais recentes primeiro.
  - Toda data de saída passa por `horaBR`; toda leitura sai como `{ recorded_at, main_rank, sub_rank, price }` (`price` como `Number` ou `null`).
  - `api/mcp.js` (default export `handler(req, res)`):
    - `POST`: `verificarToken(req.headers.authorization)`; `null` → `naoAutorizado(res)`. Senão cria `new McpServer({ name: 'bsrtracker', version: '1.0.0' })` por requisição, registra as 4 ferramentas e conecta um `new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })`; `await transport.handleRequest(req, res, req.body)`; fecha transport e server em `res.on('close')`.
    - `GET`/`DELETE`: `405` com `Allow: POST`.
    - `export const config = { maxDuration: 60 }`.
    - Ferramentas (nome, schema zod, descrição curta em pt-BR dizendo rank menor = melhor, `sub_rank 0` = sem rank, variação positiva = piorou, e que é só leitura):
      - `listar_produtos` `{ busca: z.string().optional() }`
      - `detalhe_produto` `{ asin: z.string() }`
      - `historico` `{ asin: z.string(), dias: z.number().int().min(1).max(365).default(30), incluir_concorrentes: z.boolean().default(false) }`
      - `alertas` `{ dias: z.number().int().min(1).max(365).default(7), asin: z.string().optional() }`
    - Resultado: `{ content: [{ type: 'text', text: JSON.stringify(dado) }] }`; `null` de `detalheProduto`/`historico` → `{ isError: true, content: [{ type: 'text', text: 'ASIN não encontrado: <ASIN>' }] }`; exceção do Supabase → `isError: true` com a mensagem, e `console.error('[mcp]', ferramenta, err)`.
    - Ferramentas marcadas com `annotations: { readOnlyHint: true }`.

- [ ] **Step 1: Escrever os testes que falham** em `test/dados.test.js`, com um `sb` falso (objeto encadeável que registra `.from/.select/.eq/.gte/.order/.range` e devolve linhas fixas):
  - `buscarTodas` com 2500 linhas → 3 chamadas (`0–999`, `1000–1999`, `2000–2999`) e 2500 itens; com `error` → lança.
  - `normalizarAsin(' b0abc12345 ') === 'B0ABC12345'`.
  - `detalheProduto(sb, 'b0inexiste')` com `products` vazio → `null`.
  - `historico(sb, 'b0conc', {dias: 30})` sem produto e com 2 linhas em `competitors` (parents diferentes) → `tipo: 'concorrente'` e `series.length === 2`.
  - `listarProdutos` com um produto sem leituras → item com `atual: null`, `sem_rank: false`, no fim da lista.

- [ ] **Step 2: Rodar e ver falhar.** Run: `npm i @modelcontextprotocol/sdk@^1.32 zod@^3.25 && npm test`. Expected: FAIL em `test/dados.test.js`.

- [ ] **Step 3: Mover o `categoryMap`** para `api/lib/categoryMap.js` e reexportar no `.ts`. Run: `npm run lint`. Expected: sem erro.

- [ ] **Step 4: Implementar `api/lib/dados.js` e `api/mcp.js`.**

- [ ] **Step 5: Rodar e ver passar.** Run: `npm test && npm run lint && npm run build`. Expected: tudo PASS / sem erro.

- [ ] **Step 6: Conferir o 401 localmente.** Run: `npx vercel dev`, depois `curl -si -X POST localhost:3000/api/mcp -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`. Expected: `HTTP/1.1 401` e `WWW-Authenticate: Bearer resource_metadata="https://bsrtracker.vercel.app/.well-known/oauth-protected-resource"`. Com `-H 'authorization: Bearer abc'` → também 401.

- [ ] **Step 7: Commit**
```bash
git add api/lib/categoryMap.js src/lib/categoryMap.ts api/lib/dados.js api/mcp.js test/dados.test.js package.json package-lock.json
git commit -m "feat(mcp): endpoint MCP somente leitura com 4 ferramentas"
```

### Task 5: Tela de consentimento OAuth

**Files:**
- Create: `src/pages/OAuthConsent.tsx`
- Modify: `src/App.tsx`

**Interfaces:**
- Consumes: `supabase` de `@/lib/supabase`; `supabase.auth.oauth.getAuthorizationDetails`, `approveAuthorization`, `denyAuthorization` (supabase-js 2.101.1).
- Produces: rota `/oauth/consent` **dentro** do `AuthGate` e **fora** do `Layout` (em `App.tsx`: `<Routes>` externo com `/oauth/consent` → `<OAuthConsent />` e `/*` → `<Layout><Routes>…rotas atuais…</Routes></Layout>`).

- [ ] **Step 1: Implementar `OAuthConsent`** no estilo do `Login.tsx` (Card, ícone `TrendingUp`, "BSR Tracker"):
  - Lê `authorization_id` de `useSearchParams`; ausente → "Link de autorização inválido."
  - `getAuthorizationDetails(id)`; erro → mostra `error.message`; resposta sem `authorization_id` mas com `redirect_url` → `window.location.href = redirect_url`.
  - Mostra: "**{client.name}** quer acessar o BSR Tracker com a conta **{email da sessão}**. O acesso é somente leitura." e o domínio de `redirect_uri`.
  - Botões "Permitir" (`approveAuthorization`) e "Negar" (`denyAuthorization`, `variant="outline"`); ambos desabilitados durante a chamada; sucesso → `window.location.href = data.redirect_url`.
  - Link "Sair e entrar com outra conta" → `supabase.auth.signOut()` (o `AuthGate` mostra o `Login` na mesma URL).

- [ ] **Step 2: Verificar build.** Run: `npm run lint && npm run build`. Expected: sem erro.

- [ ] **Step 3: Conferir a renderização.** Run: `npm run dev`, abrir `http://localhost:3000/oauth/consent` logado. Expected: "Link de autorização inválido." e nenhuma navegação lateral do `Layout`. `http://localhost:3000/` continua mostrando o Dashboard.

- [ ] **Step 4: Commit**
```bash
git add src/pages/OAuthConsent.tsx src/App.tsx
git commit -m "feat(mcp): tela de consentimento OAuth"
```

### Task 6: Configuração, deploy e teste de ponta a ponta

**Files:**
- Modify: `CLAUDE.md` (seção do MCP; exceção ao `requireCronSecret`; `categoryMap` agora em `api/lib/categoryMap.js`; `npm test`)

- [ ] **Step 1: Pedir ao João a configuração no dashboard do Supabase** (ele faz, o Claude não tem acesso):
  1. Authentication > OAuth Server: ligar o OAuth 2.1 Server; ligar "Allow dynamic client registration"; Authorization Path = `/oauth/consent`.
  2. Authentication > URL Configuration: Site URL = `https://bsrtracker.vercel.app`.
  3. Authentication > Users: confirmar que o pai tem usuário.
  4. Vercel > Settings > Environment Variables: confirmar que `VITE_SUPABASE_ANON_KEY` (ou `SUPABASE_ANON_KEY`) existe em Production.
  
  Verificar: `curl -s -o /dev/null -w '%{http_code}' "$SUPABASE_URL/.well-known/oauth-authorization-server/auth/v1"` → `200`.

- [ ] **Step 2: Atualizar o `CLAUDE.md`** com: o MCP (`api/mcp.js`, ferramentas, `/oauth/consent`, metadata `/.well-known/*`), a exceção do `requireCronSecret` para `api/mcp.js` e os endpoints `/.well-known`, a RLS nova (`sql/2026-11-30_mcp_somente_leitura.sql`), e `npm test` (`node --test test/`).

- [ ] **Step 3: Deploy — pedir OK ao João antes do `git push`** (publica em produção). Run: `git push origin main`. Expected: deploy "Ready" na Vercel; `curl -si -X POST https://bsrtracker.vercel.app/api/mcp` → 401 com `WWW-Authenticate`; `curl -s https://bsrtracker.vercel.app/.well-known/oauth-protected-resource` → JSON.

- [ ] **Step 4: Ponta a ponta no Claude Code.** Run: `claude mcp add --transport http bsrtracker https://bsrtracker.vercel.app/api/mcp`, abrir `claude`, `/mcp` → autenticar → login → Permitir. Expected: `bsrtracker` conectado com 4 ferramentas; pedir "liste meus produtos no bsrtracker" devolve dados. Se travar no OAuth, depurar (logs da Vercel, discovery, redirect URI); sem solução razoável, **parar e voltar ao João** (sem plano B por URL).

- [ ] **Step 5: Ponta a ponta no claude.ai.** O João adiciona em Configurações > Conectores > Adicionar conector personalizado, URL `https://bsrtracker.vercel.app/api/mcp`, sem preencher OAuth. Expected: abre o consentimento, conecta, e uma pergunta usa as ferramentas.

- [ ] **Step 6: Conferir números com o app** para 2 ou 3 produtos (`detalhe_produto` × página do produto): rank, sub rank, preço atual/mín/máx, média 7d, concorrentes. Diferenças vindas das decisões do spec (variação `null`, paginação) são registradas, não corrigidas.

- [ ] **Step 7: Commit**
```bash
git add CLAUDE.md
git commit -m "docs: MCP do bsrtracker no CLAUDE.md"
```
