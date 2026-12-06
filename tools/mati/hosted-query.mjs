// Server-only query adapter. The client is constructed by trusted runtime code.
// SQL is fixed application code, never supplied by an HTTP caller.
const rejected = () => Error('MATI database query rejected');

export function createBoundQuery(client) {
  if (!client || typeof client.unsafe !== 'function') throw rejected();
  return async (sql, args = []) => {
    try {
      if (
        typeof sql !== 'string' ||
        sql.length === 0 ||
        sql.length > 8192 ||
        sql.includes(';') ||
        !Array.isArray(args) ||
        args.length > 16 ||
        args.some(
          (v) =>
            v !== null &&
            !(
              (typeof v === 'string' &&
                v.length <= 4096 &&
                !v.includes('\0')) ||
              (typeof v === 'number' && Number.isSafeInteger(v))
            ),
        )
      )
        throw rejected();
      const indexes = [...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
      if (
        indexes.some((i) => i < 1 || i > args.length) ||
        new Set(indexes).size !== args.length
      )
        throw rejected();
      // PostgreSQL extended protocol binds values independently of SQL text.
      // No substitution, string concatenation, or server-side prepared cache.
      const rows = await client.unsafe(sql, [...args], { prepare: false });
      if (!Array.isArray(rows) || rows.length > 100) throw rejected();
      return Array.from(rows);
    } catch {
      // Do not expose driver errors, connection details, SQL, or parameter data.
      throw rejected();
    }
  };
}
