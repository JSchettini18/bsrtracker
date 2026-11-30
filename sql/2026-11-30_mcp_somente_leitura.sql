-- SELECT tablename, policyname, cmd FROM pg_policies WHERE schemaname='public' ORDER BY 1;
-- (rodar antes e depois para conferir)
--
-- MCP somente leitura: tokens OAuth (JWT com claim client_id) só leem;
-- sessões normais do app (sem client_id) continuam escrevendo.
-- Troca a policy authenticated_all (FOR ALL) por uma policy por comando.
-- Idempotente: percorre tabelas que têm authenticated_all OU authenticated_select.
-- Rodar no SQL Editor do Supabase.

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT DISTINCT tablename
    FROM pg_policies
    WHERE schemaname = 'public'
      AND policyname IN ('authenticated_all', 'authenticated_select')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS authenticated_select ON public.%I', r.tablename);
    EXECUTE format('DROP POLICY IF EXISTS authenticated_insert_app ON public.%I', r.tablename);
    EXECUTE format('DROP POLICY IF EXISTS authenticated_update_app ON public.%I', r.tablename);
    EXECUTE format('DROP POLICY IF EXISTS authenticated_delete_app ON public.%I', r.tablename);

    -- leitura: qualquer usuário autenticado (app e tokens OAuth)
    EXECUTE format(
      'CREATE POLICY authenticated_select ON public.%I FOR SELECT TO authenticated USING (true)',
      r.tablename);

    -- escrita: só quando o JWT não tem client_id (sessão do app)
    EXECUTE format(
      'CREATE POLICY authenticated_insert_app ON public.%I FOR INSERT TO authenticated WITH CHECK ((auth.jwt() ->> ''client_id'') IS NULL)',
      r.tablename);
    EXECUTE format(
      'CREATE POLICY authenticated_update_app ON public.%I FOR UPDATE TO authenticated USING ((auth.jwt() ->> ''client_id'') IS NULL) WITH CHECK ((auth.jwt() ->> ''client_id'') IS NULL)',
      r.tablename);
    EXECUTE format(
      'CREATE POLICY authenticated_delete_app ON public.%I FOR DELETE TO authenticated USING ((auth.jwt() ->> ''client_id'') IS NULL)',
      r.tablename);

    EXECUTE format('DROP POLICY IF EXISTS authenticated_all ON public.%I', r.tablename);
  END LOOP;
END
$$;

-- Teste (rodar separado): simula token OAuth; nada é gravado por causa do rollback.
-- begin;
-- set local role authenticated;
-- select set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-0000-0000-000000000000","client_id":"teste"}', true);
-- select count(*) from products;                  -- esperado: > 0 (lê)
-- update products set name = name returning asin; -- esperado: 0 linhas (não escreve)
-- select set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-0000-0000-000000000000"}', true);
-- update products set name = name returning asin; -- esperado: todas as linhas (sessão do app escreve)
-- rollback;

-- Voltar ao estado anterior (rodar só se o app quebrar):
-- DO $$
-- DECLARE r record;
-- BEGIN
--   FOR r IN
--     SELECT DISTINCT tablename FROM pg_policies
--     WHERE schemaname = 'public' AND policyname IN ('authenticated_select', 'authenticated_insert_app', 'authenticated_update_app', 'authenticated_delete_app')
--   LOOP
--     EXECUTE format('DROP POLICY IF EXISTS authenticated_all ON public.%I', r.tablename);
--     EXECUTE format('CREATE POLICY authenticated_all ON public.%I FOR ALL TO authenticated USING (true) WITH CHECK (true)', r.tablename);
--     EXECUTE format('DROP POLICY IF EXISTS authenticated_select ON public.%I', r.tablename);
--     EXECUTE format('DROP POLICY IF EXISTS authenticated_insert_app ON public.%I', r.tablename);
--     EXECUTE format('DROP POLICY IF EXISTS authenticated_update_app ON public.%I', r.tablename);
--     EXECUTE format('DROP POLICY IF EXISTS authenticated_delete_app ON public.%I', r.tablename);
--   END LOOP;
-- END
-- $$;
