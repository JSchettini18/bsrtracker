# Ativação do MCP do bsrtracker

Passos manuais para colocar o MCP no ar. **A ordem importa:** o SQL de RLS tem que rodar antes de ligar o OAuth Server. Senão, os tokens emitidos para o Claude conseguem escrever no banco enquanto a policy antiga `authenticated_all` ainda vale.

## 1. Conferir o banco (SQL Editor do Supabase)

```sql
-- não deve voltar nenhuma view nem função security definer além de check_cron_secret
select table_name from information_schema.views where table_schema = 'public';
select proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.prosecdef;
-- policies atuais (anotar; procurar allow_* antigas do README)
select tablename, policyname, cmd, roles from pg_policies where schemaname = 'public' order by 1, 2;
```

Se aparecer policy `allow_select ... USING (true)` para `public`/`anon`, ela permite leitura sem login: remova antes de seguir.

## 2. Rodar `sql/2026-11-30_mcp_somente_leitura.sql`

- Cole o arquivo inteiro no SQL Editor e rode.
- Se ele abortar, a mensagem lista as policies de escrita desconhecidas ou as tabelas sem RLS. Nada é gravado nesse caso. Resolva os itens à mão (por exemplo, `drop policy allow_insert on <tabela>;`) e rode de novo.
- Depois, rode o bloco "Teste (rodar separado)" do fim do arquivo. O resultado esperado é que o token com `client_id` lê, mas não escreve, e que a sessão do app escreve.

## 3. Conferir o app no navegador

Em um produto, cadastre um concorrente de teste, edite o nome do produto e remova o concorrente. Tudo tem que funcionar como antes. Se falhar, rode o SQL de volta (comentado no fim do arquivo) e pare.

## 4. Vercel

- Em Settings > Environment Variables (Production), confira se existe `SUPABASE_ANON_KEY` ou `VITE_SUPABASE_ANON_KEY`.
- Confira também se `SUPABASE_URL` está **sem barra no final**.
- Faça o merge de `feat/mcp` em `main` e o push. O deploy sai automático.
- Teste com `curl -si -X POST https://bsrtracker.vercel.app/api/mcp`. O esperado é `401` com o header `WWW-Authenticate`.
- Teste com `curl -s https://bsrtracker.vercel.app/.well-known/oauth-protected-resource`. O esperado é um JSON com `authorization_servers`.

O OAuth só funciona no domínio de produção. Deploys de preview não servem para testar, porque a URL do recurso é fixa.

## 5. Ligar o OAuth no Supabase

- Em Authentication > OAuth Server:
  - ligue o OAuth 2.1 Server;
  - ligue "Allow dynamic client registration";
  - defina o Authorization Path como `/oauth/consent`.
- Em Authentication > URL Configuration, defina o Site URL como `https://bsrtracker.vercel.app`.
- Em Authentication > Users, confira se o pai tem usuário.
- Teste com `curl -s -o /dev/null -w '%{http_code}' https://<projeto>.supabase.co/.well-known/oauth-authorization-server/auth/v1`. O esperado é `200`.

## 6. Conectar

- **Claude Code:** rode `claude mcp add --transport http bsrtracker https://bsrtracker.vercel.app/api/mcp`. Depois, dentro do `claude`, rode `/mcp`, autentique, faça login e clique em Permitir.
- **claude.ai** (cada pessoa na própria conta): vá em Configurações > Conectores > Adicionar conector personalizado, use a URL `https://bsrtracker.vercel.app/api/mcp` e deixe os campos de OAuth em branco.
- Confira 2 ou 3 produtos com `detalhe_produto` contra a página do produto no app: rank, sub rank, preço atual/mín/máx, média de 7 dias e concorrentes.
  - Diferenças esperadas e aceitas:
    - variação `null` quando falta leitura ou o rank é 0 (o app mostra 0);
    - o histórico completo, paginado (o app pode cortar em 1000 leituras);
    - a faixa de preço inclui o valor máximo.

## Revogar acesso

Desconecte o conector no claude.ai ou no Claude Code. O token já emitido vale até expirar (cerca de 1h).
