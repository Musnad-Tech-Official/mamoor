/* global window:readonly */
import { createIdentityController } from './controller';
import { createWebAuthorizationTransport } from './web-authorization';
import {
  createWebAuthActions,
  createWebIdentityTransport,
} from './web-transport';

export function getAppSession() {
  if (typeof window === 'undefined' || window.location.protocol !== 'https:')
    return null;
  const origin = window.location.origin;
  const fetcher = window.fetch.bind(window);
  return {
    identity: createIdentityController(
      createWebIdentityTransport(origin, fetcher),
    ),
    authorization: createWebAuthorizationTransport(origin, fetcher),
    actions: createWebAuthActions(origin, fetcher),
  };
}
