BEGIN;

DO $$
BEGIN
  IF to_regnamespace('mamoor_foundation') IS NULL THEN
    RAISE EXCEPTION 'foundation schema missing';
  END IF;
  IF has_schema_privilege('anon', 'mamoor_foundation', 'USAGE')
    OR has_schema_privilege('anon', 'mamoor_foundation', 'CREATE')
    OR has_schema_privilege('authenticated', 'mamoor_foundation', 'USAGE')
    OR has_schema_privilege('authenticated', 'mamoor_foundation', 'CREATE') THEN
    RAISE EXCEPTION 'private schema access regression';
  END IF;
  IF to_regclass('public.mamoor_rls_foundation_fixture') IS NOT NULL THEN
    RAISE EXCEPTION 'unexpected existing test fixture';
  END IF;
END $$;

CREATE TABLE public.mamoor_rls_foundation_fixture (
  owner_id uuid NOT NULL,
  value text NOT NULL
);
REVOKE ALL ON public.mamoor_rls_foundation_fixture FROM PUBLIC, anon, authenticated;
INSERT INTO public.mamoor_rls_foundation_fixture VALUES
  ('00000000-0000-4000-8000-000000000001', 'synthetic-a'),
  ('00000000-0000-4000-8000-000000000002', 'synthetic-b');
ALTER TABLE public.mamoor_rls_foundation_fixture ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.mamoor_rls_foundation_fixture TO anon, authenticated;
CREATE POLICY fixture_owner_select ON public.mamoor_rls_foundation_fixture
  FOR SELECT TO authenticated USING ((SELECT auth.uid()) = owner_id);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);
DO $$
BEGIN
  IF current_user <> 'authenticated' OR (SELECT count(*) FROM public.mamoor_rls_foundation_fixture) <> 1
    OR NOT EXISTS (SELECT 1 FROM public.mamoor_rls_foundation_fixture WHERE value = 'synthetic-a')
    OR EXISTS (SELECT 1 FROM public.mamoor_rls_foundation_fixture WHERE value = 'synthetic-b') THEN
    RAISE EXCEPTION 'authenticated fixture A isolation failed';
  END IF;
END $$;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000002', true);
DO $$
BEGIN
  IF (SELECT count(*) FROM public.mamoor_rls_foundation_fixture) <> 1
    OR NOT EXISTS (SELECT 1 FROM public.mamoor_rls_foundation_fixture WHERE value = 'synthetic-b')
    OR EXISTS (SELECT 1 FROM public.mamoor_rls_foundation_fixture WHERE value = 'synthetic-a') THEN
    RAISE EXCEPTION 'authenticated fixture B isolation failed';
  END IF;
  BEGIN
    INSERT INTO public.mamoor_rls_foundation_fixture VALUES
      ('00000000-0000-4000-8000-000000000002', 'unauthorized-write');
    RAISE EXCEPTION 'unexpected client insert';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END $$;

RESET ROLE;
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claim.sub', '', true);
DO $$
BEGIN
  IF current_user <> 'anon' OR (SELECT count(*) FROM public.mamoor_rls_foundation_fixture) <> 0 THEN
    RAISE EXCEPTION 'anonymous fixture visibility regression';
  END IF;
END $$;
RESET ROLE;

ROLLBACK;
SELECT 'FOUNDATION_RLS_PASS' AS result,
  to_regclass('public.mamoor_rls_foundation_fixture') IS NULL AS fixture_removed;
