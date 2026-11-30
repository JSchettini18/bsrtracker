# MCP do BSR Tracker — design

Data: 2026-11-30

## Intenção

Dar ao Claude acesso direto aos dados do BSR Tracker para análises da loja feitas junto com o MCP do Sellerboard (o mesmo modo de trabalho do projeto `analisemercado`). Hoje esses dados só aparecem no app ou saem em exportações manuais (ex.: `bsr_history` para o `calibrar_bsr.py`).

Duas pessoas vão usar: o João e o pai dele, cada um com a própria conta. Precisa funcionar no **claude.ai** (web/desktop/celular) e no **Claude Code**.

## Objetivos

- Expor, só para leitura, **exatamente o que o app mostra**: para cada produto próprio, rank (`main_rank`), sub rank (`sub_rank`) e preço, atuais e no histórico; para cada concorrente, os mesmos três campos; e os alertas.
- Usar ASIN como chave em todas as respostas, para o Claude cruzar com o Sellerboard.
- Login individual pela conta do Supabase Auth que cada um já usa no app, com acesso revogável por pessoa.
- **Só leitura garantida no banco**, como o MCP do Sellerboard: o token emitido para o Claude não consegue escrever nada, nem chamando o Supabase direto. Alterações continuam sendo feitas pelo app no navegador (decisão do João).

## Fora de escopo

- Estimativa de vendas a partir do BSR (a curva do `analisemercado/extension/analyzer.js`). O usuário disse explicitamente que não precisa disso.
- Tabelas da mineração reversa (`mineracao_*`): não aparecem no app.
- Qualquer escrita (cadastrar/editar/remover produto ou concorrente, disparar coleta).

## Anti-objetivos

- Não pode abrir acesso aos dados sem login. Nada de segredo na URL nem endpoint sem autenticação.
- Não pode usar a `SUPABASE_SERVICE_KEY` para atender o usuário do MCP: as consultas passam pelo token do próprio usuário, e o RLS continua valendo.
- Os números não podem divergir do app: mesmas regras de "Sem rank", médias e variação.

## Restrições

- `api/` é JavaScript ESM puro (`.js`), porque TypeScript em `api/` quebra o build na Vercel. `api/lib/` não vira endpoint.
- O app fica em `https://bsrtracker.vercel.app`. O `vercel.json` hoje reescreve tudo que não é `/api/*` para `index.html`.
- Supabase: as chaves de assinatura do projeto já são assimétricas (JWKS em `/auth/v1/.well-known/jwks.json` com ES256). O OAuth 2.1 Server do Supabase está em **beta** e ainda **desligado** neste projeto (o discovery retorna 404).
- O `@supabase/supabase-js` 2.101.1 já instalado tem `auth.oauth.getAuthorizationDetails`, `approveAuthorization`, `denyAuthorization`, `listGrants` e `revokeGrant`.
- RLS: policy `authenticated_all` (role `authenticated`) em todas as tabelas; cadastro público desligado.
- O claude.ai exige PKCE S256; redirect `https://claude.ai/api/mcp/auth_callback`. O Claude Code usa redirect loopback. Ambos suportam registro dinâmico de cliente (DCR). O Supabase não documenta CIMD, então usar DCR.
- Plano individual do claude.ai: cada pessoa adiciona o conector na própria conta (não há compartilhamento).
- O PostgREST devolve no máximo 1000 linhas por requisição (padrão do Supabase).

## Abordagens consideradas

1. **OAuth com a conta do Supabase (escolhida).** O Supabase Auth vira o servidor OAuth (DCR ligado). O app ganha uma tela de consentimento. O MCP valida o JWT pelo JWKS e consulta o Supabase com esse token. Login individual e revogável, sem service key, funciona no claude.ai e no Claude Code. Contras: o recurso está em beta e há relatos de falha na conexão claude.ai ↔ OAuth, então pode exigir depuração.
2. **Token fixo no header `Authorization`.** Seria o mais simples, mas no claude.ai o campo "Request headers" está em beta e liberado só para algumas organizações. Descartada.
3. **Segredo na URL (sem login).** Funciona em qualquer cliente, mas a URL vira senha: um vazamento dá acesso aos dados, sem identificar quem consultou nem permitir revogar por pessoa. Descartada; serve só de plano B temporário se o beta travar.

O usuário escolheu a 1 ("vamos entrar com a própria conta").

## Design

### Peças

1. **Configuração do Supabase (manual, feita pelo João no dashboard):**
   - Authentication > OAuth Server: ligar o OAuth 2.1 Server e o registro dinâmico de clientes; Authorization Path = `/oauth/consent`.
   - Authentication > URL Configuration: Site URL = `https://bsrtracker.vercel.app` (conferir o valor atual).
   - Conferir que o pai tem usuário no Supabase Auth (criado no dashboard).
2. **Tela de consentimento no frontend:** rota `/oauth/consent` em `src/App.tsx`, fora do `Layout` mas dentro do `AuthGate`. Sem sessão, o `AuthGate` já mostra o `Login` na mesma URL, e o `authorization_id` da query sobrevive ao login. A página chama `getAuthorizationDetails(authorization_id)`; se a resposta vier sem `authorization_id` (consentimento já dado), redireciona para `redirect_url`. Senão, mostra "<nome do cliente> quer acessar o BSR Tracker com a conta <email>" e os botões Permitir/Negar (`approveAuthorization` / `denyAuthorization`, depois `window.location.href = data.redirect_url`).
3. **Endpoint MCP `api/mcp.js`:** transporte Streamable HTTP, sem estado (sem sessão entre requisições). A cada requisição:
   - Sem `Authorization: Bearer`, ou com token inválido: `401` com `WWW-Authenticate: Bearer resource_metadata="https://bsrtracker.vercel.app/.well-known/oauth-protected-resource"`.
   - Valida o JWT com `jose` (`createRemoteJWKSet` no JWKS do projeto; `issuer` = `<SUPABASE_URL>/auth/v1`; `audience` = `authenticated`; `exp`). O JWKS fica em cache no escopo do módulo.
   - Cria um client do Supabase com a anon key e o header `Authorization: Bearer <token do usuário>`, para o RLS valer.
   - É exceção à regra "todo endpoint de `api/` chama `requireCronSecret`": a autenticação aqui é OAuth. Atualizar o `CLAUDE.md` dizendo isso.
4. **Metadata do recurso protegido (RFC 9728):** `GET /.well-known/oauth-protected-resource` (e a variante com sufixo `/.well-known/oauth-protected-resource/api/mcp`) devolve `{ "resource": "https://bsrtracker.vercel.app/api/mcp", "authorization_servers": ["<SUPABASE_URL>/auth/v1"], "bearer_methods_supported": ["header"] }`. Servido por uma função em `api/` com rewrite no `vercel.json`, colocado antes do rewrite do SPA.
5. **RLS somente leitura para tokens OAuth:** um arquivo novo, `sql/2026-11-30_mcp_somente_leitura.sql`, rodado no SQL Editor do Supabase, troca a policy `authenticated_all` (`FOR ALL ... USING (true) WITH CHECK (true)`) de **todas** as tabelas com RLS no schema `public` (`products`, `bsr_history`, `alerts`, `competitors`, `competitor_history`, `mineracao_vendedores`, `mineracao_produtos`; conferir a lista real em `pg_policies` antes) por duas policies:
   - `SELECT` para `authenticated`, `USING (true)`;
   - `INSERT`/`UPDATE`/`DELETE` para `authenticated` somente quando `(auth.jwt() ->> 'client_id') IS NULL`, ou seja, sessão normal do app, e não token emitido pelo OAuth Server.
   
   Os coletores e o `mineracao_upsert.py` usam a service key e não são afetados. O SQL precisa ser idempotente (`DROP POLICY IF EXISTS`) e trazer, em comentário, o SQL para voltar à policy antiga.
6. **Variáveis de ambiente novas nas funções:** `SUPABASE_ANON_KEY` (ou reaproveitar `VITE_SUPABASE_ANON_KEY` se já estiver disponível em runtime na Vercel). O `SUPABASE_URL` já existe.

### Ferramentas (todas só leitura)

Convenções em todas as respostas: ASIN como chave; datas em `America/Sao_Paulo` (ISO com offset); rank menor = melhor; `sub_rank = 0` = "Sem rank" (sinalizado explicitamente e fora das médias); `variation_pct` positivo = piorou; categorias traduzidas para pt-BR pelo `categoryMap` (IDs não mapeados aparecem crus); preço em R$ (`null` quando não houve leitura de preço).

1. **`listar_produtos`** (espelha o Dashboard): para cada produto, `asin`, `nome`, categoria e subcategoria, leitura atual (`main_rank`, `sub_rank`, `price`, `recorded_at`), leitura anterior, variação % do `sub_rank` entre as duas, tendência de 3 dias (`up`/`down`/`stable`, com limiar de ±5%, como o app), flag `sem_rank` e número de concorrentes ativos. Sem parâmetros obrigatórios; filtro opcional por texto (nome/ASIN).
2. **`detalhe_produto(asin)`** (espelha o topo do ProductDetail): leitura atual e anterior, preço atual/mínimo/máximo (com a data de cada um), média do `sub_rank` nos últimos 7 dias contra os 7 anteriores e a variação %, faixas de preço × BSR médio (faixas de R$ 5, a partir de 5 leituras, como o app) e a lista de concorrentes com a última leitura de cada um (`main_rank`, `sub_rank`, `price`, `recorded_at`, `active`, flag de desatualizado quando a última leitura tem 24h ou mais).
3. **`historico(asin, dias = 30, incluir_concorrentes = false)`**: as leituras cruas (`recorded_at`, `main_rank`, `sub_rank`, `price`). O `asin` pode ser de produto próprio ou de concorrente (busca em `products` e depois em `competitors.competitor_asin`). Com `incluir_concorrentes = true` num produto próprio, devolve também o histórico de cada concorrente no mesmo período. Pagina por trás para não bater no limite de 1000 linhas.
4. **`alertas(dias = 7, asin?)`**: registros de `alerts` (`asin`, `product_name`, `rank_before`, `rank_after`, `variation_pct`, `direction`, `insight`, `created_at`), mais recentes primeiro.

As regras de média/variação/tendência devem ser as mesmas do app (`src/pages/Dashboard.tsx`, `ProductDetail.tsx`, `Compare.tsx`). Se precisar extrair para um módulo compartilhado, ele tem que ser JS consumível por `api/` (ver "Deixado para quem construir").

### Uso

- claude.ai: Configurações > Conectores > Adicionar conector personalizado, URL `https://bsrtracker.vercel.app/api/mcp`, sem campos de OAuth preenchidos (DCR). Ao conectar, abre o login/consentimento do bsrtracker.
- Claude Code: `claude mcp add --transport http bsrtracker https://bsrtracker.vercel.app/api/mcp`, depois `/mcp` para autenticar.
- Revogar acesso: desconectar no claude.ai ou revogar o grant (`revokeGrant`). Uma tela para isso no app fica fora deste escopo.

### Verificação

Não há suíte de testes no projeto. Verificar:
- O fluxo OAuth de ponta a ponta **primeiro** (é o maior risco): conectar no Claude Code e no claude.ai, fazer login, aprovar e chamar uma ferramenta.
- Requisição sem token e com token adulterado ou expirado devolve 401 com `WWW-Authenticate`.
- Com o token OAuth, `SELECT` no PostgREST funciona e `INSERT`/`UPDATE`/`DELETE` são negados (testar com `curl` direto no `/rest/v1/`).
- Depois do SQL de RLS, o app no navegador continua cadastrando, editando e removendo produto e concorrente.
- Os números de `listar_produtos` e `detalhe_produto` conferem com o app para 2 ou 3 produtos.
- `npm run lint` e `npm run build` passam.

## Decisões tomadas pelo Claude (revisar)

- **Revogação:** o token já emitido continua valendo até o `exp` (padrão de 1h), mesmo depois de `revokeGrant` ou de desconectar. Isso é aceitável para 2 usuários; não há checagem de sessão por requisição.
- **Plano B (segredo na URL):** fica fora deste plano. Se o fluxo OAuth com o claude.ai não funcionar depois de uma depuração razoável, o trabalho para e a decisão volta ao João.
- **Divergências do app:** o MCP faz o certo e não copia defeitos do app. Ele pagina o histórico (o app carrega `bsr_history (*)` embutido, sem paginar) e, com uma leitura só, considera que não há leitura anterior (variação `null`). Se a conferência mostrar diferença por causa disso, ela é registrada; corrigir o app fica fora deste escopo.

## Deixado para quem construir

- Biblioteca do MCP: `@modelcontextprotocol/sdk` (`StreamableHTTPServerTransport` sem estado) ou `mcp-handler` da Vercel, desde que funcione como Vercel Function em JS ESM.
- Como compartilhar o `categoryMap` com `api/` (ex.: mover os dados para um `.js` importado pelos dois lados, ou duplicar com aviso no `CLAUDE.md`, como já é feito com os insights).
- Nomes de campos em pt-BR ou inglês nas respostas, formato (JSON enxuto) e descrição de cada ferramenta para o modelo.
- Visual da tela de consentimento (seguir o estilo do `Login.tsx`).
- `maxDuration` do endpoint e o cache do JWKS.
