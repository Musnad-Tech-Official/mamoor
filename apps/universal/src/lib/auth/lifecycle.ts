import type { IdentityState, createIdentityController } from './controller';

type Controller = ReturnType<typeof createIdentityController>;

/** Presentation gate, not an authorization source. Backgrounding hides identity
 * immediately. Stale work never republishes identity after a newer transition. */
export function createIdentityLifecycle(
  controller: Controller,
  publish: (state: IdentityState) => void,
) {
  const blocked: IdentityState = Object.freeze({ kind: 'blocked' });
  const checking: IdentityState = Object.freeze({ kind: 'checking' });
  let visible: IdentityState = blocked;
  let active = false;
  let disposed = false;
  let generation = 0;
  let tail = Promise.resolve();

  function show(state: IdentityState) {
    visible = state;
    if (!disposed) publish(state);
  }

  function enqueue(operation: () => Promise<boolean>, always = false) {
    const ticket = ++generation;
    show(always ? blocked : checking);
    const work = tail.then(async () => {
      if (!always && (disposed || !active || ticket !== generation))
        return false;
      let ok: boolean;
      try {
        ok = await operation();
      } catch {
        if (!disposed && active && ticket === generation) show(blocked);
        return false;
      }
      if (!disposed && active && ticket === generation) {
        show(controller.state());
        return ok;
      }
      return false;
    });
    tail = work.then(
      () => undefined,
      () => undefined,
    );
    return work;
  }

  return Object.freeze({
    state: () => visible,
    foreground() {
      if (disposed) return Promise.resolve(false);
      active = true;
      return enqueue(() => controller.restore());
    },
    background() {
      active = false;
      ++generation;
      show(blocked);
    },
    signIn(email: string, password: string) {
      if (disposed || !active || visible.kind !== 'signed-out')
        return Promise.resolve(false);
      return enqueue(() => controller.signIn(email, password));
    },
    runTask(
      expected: 'signed-out' | 'identity-verified',
      operation: () => Promise<boolean>,
    ) {
      if (disposed || !active || visible.kind !== expected)
        return Promise.resolve(false);
      return enqueue(operation);
    },
    signOut() {
      if (disposed) return Promise.resolve(false);
      return enqueue(() => controller.signOut(), true);
    },
    dispose() {
      disposed = true;
      active = false;
      ++generation;
      visible = blocked;
    },
  });
}
