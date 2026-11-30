# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Comandos

```bash
npm run dev      # Vite em http://localhost:3000 (somente frontend; /api não roda aqui)
npx vercel dev   # frontend + serverless functions de api/ localmente
npm run build    # vite build -> dist/
npm run lint     # tsc --noEmit (único "lint"; não há ESLint)
```

`npm test` roda `node --test test/*.test.js` (testes das regras do MCP: métricas, dados, OAuth, ferramentas). Os endpoints `api/test-*.js` são diagnósticos manuais da SP-API, não testes. Todo endpoint de `api/` (exceto `api/mcp.js` e os `/.well-known`, ver MCP abaixo) exige `Authorization: Bearer <cron_secret>` (valor no Supabase Vault, segredo `cron_secret`), ex.: `curl -H "Authorization: Bearer $SECRET" https://bsrtracker.vercel.app/api/test-auth`:
- `GET /api/test-auth` — testa o OAuth (troca do refresh token)
- `GET /api/test-spapi` — conectividade; `?asin=B0XXXX` retorna o `getBSR()` cru daquele ASIN
- `GET /api/collect-bsr?sync=1` / `GET /api/collect-competitors?sync=1&limit=N` — executam a coleta de forma síncrona e devolvem o resumo completo (útil para depurar)

## Arquitetura

Rastreador de BSR (Best Seller Rank) da Amazon Brasil (marketplace `A2Q3Y263D00KWC`) para vendedores FBA. São duas metades que só se comunicam via Supabase:

**Coleta (backend, `api/`)** — Vercel Serverless Functions em JavaScript ESM puro (`.js`, não TS: TypeScript em `api/` quebrava o build na Vercel). Helpers ficam em `lib/` na raiz: todo arquivo sob `api/` vira uma Vercel Function (limite de 12 no plano Hobby); nunca coloque helpers em `api/`.
- `lib/spapi.js` `getBSR(asin)`: troca o refresh token por um access token (a cada chamada, sem cache) e chama `GET /products/pricing/v0/items/{asin}/offers`. Só usa o header `x-amz-access-token`, sem AWS SigV4. O endpoint de catalog retornava 403, por isso o BSR vem do endpoint de pricing: `SalesRankings[0]` = principal, `[1]` = subcategoria, `BuyBoxPrices[0].LandedPrice.Amount` = preço. Rank ausente vira `0`.
- `api/collect-bsr.js`: percorre todos os `products`, atualiza `main_category`/`sub_category`, insere em `bsr_history` e, se houver leitura anterior, insere um registro em `alerts` com variação % e insight. O alerta é calculado sobre `main_rank` e é pulado quando um dos ranks é 0 (stockout) ou o resultado é NaN.
- `api/collect-competitors.js`: endpoint separado para não disputar o `maxDuration: 300` com a coleta própria. Processa em lotes (`?limit=`, padrão 25) os concorrentes ativos (`competitors.active = true`) mais desatualizados primeiro, gravando em `competitor_history`. Chamadas repetidas drenam a fila sem precisar de offset.
- Os dois coletores são disparados por cron do Supabase (pg_cron + pg_net, timeout de ~5s). Por isso respondem `202` na hora e continuam o trabalho via `waitUntil` de `@vercel/functions`; o resultado só aparece nos logs da Vercel. Ambos fazem até 3 tentativas em caso de 429 (esperas de 10s e 15s) e aguardam 2s entre ASINs.
- Autenticação de `api/`: `lib/auth.js` `requireCronSecret(req, res)` valida o Bearer pela RPC `check_cron_secret` (security definer, executável só pelo `service_role`), que compara com `vault.decrypted_secrets` `cron_secret`. Os jobs do pg_cron leem o segredo do Vault no próprio comando. Endpoint novo em `api/` deve chamar `requireCronSecret` no início, exceto `api/mcp.js` e `api/oauth-protected-resource.js`/`api/oauth-authorization-server.js` (os `/.well-known`), que não usam o cron secret.

**Frontend (`src/`)** — React 19 + Vite + Tailwind 4 + shadcn/ui (sobre base-ui) + Recharts. Lê e escreve **direto no Supabase** com a anon key + sessão do Supabase Auth (`src/lib/supabase.ts`) via React Query, sem passar por `api/`. `src/components/AuthGate.tsx` mostra `src/pages/Login.tsx` enquanto não há sessão (email/senha; cadastro público desligado, usuários criados no dashboard). CRUD de produtos e concorrentes, exportação CSV, comparação e cálculos de média/variação ficam dentro das próprias páginas (`src/pages/*.tsx`, que são grandes). `src/lib/insights.ts` duplica o texto dos insights que `collect-bsr.js` grava; altere os dois juntos. `lib/categoryMap.js` (re-exportado por `src/lib/categoryMap.ts`) traduz IDs de categoria da Amazon para nomes em pt-BR (IDs não mapeados aparecem crus). Alias `@` -> `src/`. O `vercel.json` reescreve tudo que não é `/api/*` nem `/.well-known/*` para `index.html` (SPA).

**MCP (somente leitura)** — servidor MCP remoto para Claude (claude.ai e Claude Code) consultar os dados.
- `api/mcp.js`: Streamable HTTP, stateless, só POST; sem token válido responde 401 com `WWW-Authenticate`. Valida o JWT do Supabase via JWKS (`lib/oauth.js`) e consulta o Supabase com o **token do próprio usuário** (RLS vale; nunca a service key).
- 4 ferramentas: `listar_produtos`, `detalhe_produto`, `historico`, `alertas`. `lib/ferramentas.js` registra, `lib/dados.js` consulta, `lib/metricas.js` tem as regras puras de métrica, espelhando o app: mudou regra em Dashboard/ProductDetail, espelhe lá.
- Metadata OAuth: `/.well-known/oauth-protected-resource` e `/.well-known/oauth-authorization-server` (`api/oauth-*.js`) via rewrites do `vercel.json`.
- Consentimento: `/oauth/consent` (`src/pages/OAuthConsent.tsx`), fora do Layout e dentro do AuthGate. Usa o OAuth 2.1 Server do Supabase (beta) com Dynamic Client Registration ligado e Authorization Path `/oauth/consent`.
- Conectar: claude.ai > Conectores > Adicionar conector personalizado, URL `https://bsrtracker.vercel.app/api/mcp` (sem campos OAuth). Claude Code: `claude mcp add --transport http bsrtracker https://bsrtracker.vercel.app/api/mcp`.

**Persistência (Supabase/Postgres)** — tabelas `products`, `bsr_history`, `alerts`, `competitors` (`parent_asin`, `competitor_asin`, `name`, `active`) e `competitor_history` (`competitor_id`). `bsr_history` e `alerts` referenciam `products.asin` (não o UUID). O RLS é por comando (`sql/2026-11-30_mcp_somente_leitura.sql`, rodar no SQL Editor do Supabase; substitui a antiga `authenticated_all`): SELECT para `authenticated` (`authenticated_select`); INSERT/UPDATE/DELETE (`authenticated_*_app`) só quando o claim `client_id` do JWT é nulo, ou seja, tokens OAuth do MCP são somente leitura e sessões do app escrevem normalmente. O script aborta se sobrar policy de escrita desconhecida ou tabela sem RLS. Anon sem login não lê nada. Os coletores usam a service key e ignoram o RLS. Não há migrations no repo; o SQL das tabelas principais está no README.

Convenções de domínio:
- Rank menor = melhor. `direction: 'up'` = melhorou; `variation_pct` positivo = piorou. Os gráficos usam eixo Y invertido.
- `sub_rank = 0` significa sem rank/stockout: exibe o badge "Sem rank", não gera alerta e fica de fora das médias.

## Ambiente

- Frontend: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`.
- Funções em `api/`: `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `SUPABASE_ANON_KEY` (usada pelo MCP; cai para `VITE_SUPABASE_ANON_KEY`), `SP_API_CLIENT_ID`, `SP_API_CLIENT_SECRET`, `SP_API_REFRESH_TOKEN`, `SP_API_MARKETPLACE_ID`.
- `GEMINI_API_KEY`/`APP_URL` em `.env.example` e o `define` em `vite.config.ts` são resquícios do template do Google AI Studio; o Gemini não é usado no código.
- O README está parcialmente desatualizado: fala em delay de 3s (o código usa 2s) e não traz o SQL de `competitors`/`competitor_history`. Em caso de divergência, vale o código.
