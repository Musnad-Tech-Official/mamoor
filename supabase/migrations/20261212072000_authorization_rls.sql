BEGIN;

ALTER TABLE mamoor_authz.accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE mamoor_authz.mosque_scopes ENABLE ROW LEVEL SECURITY;
ALTER TABLE mamoor_authz.halaqa_scopes ENABLE ROW LEVEL SECURITY;
ALTER TABLE mamoor_authz.role_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE mamoor_authz.role_grant_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE mamoor_authz.admin_write_guard ENABLE ROW LEVEL SECURITY;

-- The private schema is not exposed by PostgREST. Its sole client-readable
-- relation is filtered by RLS and permits only the context projection.
CREATE FUNCTION mamoor_authz.current_actor()
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT a.user_id
  FROM mamoor_authz.accounts AS a
  WHERE a.user_id = auth.uid() AND a.status = 'active'
    AND auth.jwt() ->> 'is_anonymous' = 'false'
$function$;

CREATE FUNCTION mamoor_authz.can_select_context(context_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM mamoor_authz.eligible_grants(mamoor_authz.current_actor()) AS g
    WHERE g.grant_id = context_id
      AND (g.role NOT IN ('super_admin', 'mosque_admin') OR auth.jwt() ->> 'aal' = 'aal2')
  )
$function$;

CREATE POLICY read_current_contexts ON mamoor_authz.role_grants
FOR SELECT TO authenticated
USING (mamoor_authz.can_select_context(grant_id));

GRANT USAGE ON SCHEMA mamoor_authz TO authenticated;
GRANT USAGE ON TYPE mamoor_authz.role_code TO authenticated;
GRANT SELECT (grant_id, role, mosque_id, halaqa_id)
  ON mamoor_authz.role_grants TO authenticated;

CREATE FUNCTION public.mamoor_authorization_contexts()
RETURNS TABLE (grant_id uuid, role text, mosque_id uuid, halaqa_id uuid)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT g.grant_id, g.role::text, g.mosque_id, g.halaqa_id
  FROM mamoor_authz.role_grants AS g
  ORDER BY g.role, g.mosque_id, g.halaqa_id, g.grant_id
$function$;

CREATE FUNCTION public.mamoor_validate_context(context_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM mamoor_authz.role_grants AS g WHERE g.grant_id = context_id
  )
$function$;

REVOKE ALL ON FUNCTION mamoor_authz.current_actor() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION mamoor_authz.can_select_context(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION mamoor_authz.can_select_context(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.mamoor_authorization_contexts(),
  public.mamoor_validate_context(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mamoor_authorization_contexts(),
  public.mamoor_validate_context(uuid) TO authenticated;

COMMIT;
