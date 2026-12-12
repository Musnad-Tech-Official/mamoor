// Metro supplies the platform-specific composition. Other runtimes have no
// configured identity service.
export function getAppSession(): ReturnType<
  typeof import('./app-session.web').getAppSession
> {
  return null;
}
