import { routes } from './http-routes';
import { withoutIdleMcpListener } from './mcp-listener';
import { OAuthProvider } from '@cloudflare/workers-oauth-provider';
import type { TokenExchangeCallbackOptions, TokenExchangeCallbackResult } from '@cloudflare/workers-oauth-provider';
import { SimklMCP } from './mcp-agent.js';
import authHandler from './auth-handler.js';
import { refreshSimklToken, type SimklAuthProps, type SimklOAuthEnv, type SimklTokenSet } from './auth/simkl-oauth.js';

export { SimklMCP };
export { SimklLibraryCache } from './library/cache.js';
export { SimklIdResolutionGuard } from './api/id-resolution-object.js';

type Env = WorkerEnv & SimklOAuthEnv;

const REFRESH_SAFETY_WINDOW_MS = 60_000;
const inFlightRefreshes = new Map<string, Promise<SimklTokenSet>>();

function secondsUntilExpiry(expiresAt: number): number {
  return Math.max(1, Math.floor((expiresAt - Date.now()) / 1000));
}

function propsToTokenSet(props: SimklAuthProps): SimklTokenSet {
  return {
    accessToken: props.simklToken,
    refreshToken: props.simklRefreshToken,
    expiresAt: props.simklExpiresAt,
    refreshExpiresAt: props.simklRefreshExpiresAt,
    ...(props.simklScope ? { scope: props.simklScope } : {}),
  };
}

function tokenSetToProps(tokenSet: SimklTokenSet, oldProps: SimklAuthProps): SimklAuthProps {
  return {
    ...oldProps,
    simklToken: tokenSet.accessToken,
    simklRefreshToken: tokenSet.refreshToken || oldProps.simklRefreshToken,
    simklExpiresAt: tokenSet.expiresAt,
    simklRefreshExpiresAt: tokenSet.refreshExpiresAt,
    ...(tokenSet.scope ? { simklScope: tokenSet.scope } : {}),
  };
}

export function createSimklTokenExchangeCallback(env: SimklOAuthEnv) {
  return async (options: TokenExchangeCallbackOptions): Promise<TokenExchangeCallbackResult> => {
    const currentProps = options.props as SimklAuthProps;
    if (options.grantType === 'authorization_code') {
      return { newProps: currentProps, accessTokenTTL: secondsUntilExpiry(currentProps.simklExpiresAt) };
    }

    if (typeof currentProps?.simklRefreshToken !== 'string' || !currentProps.simklRefreshToken) {
      throw new Error('Unable to refresh Simkl token');
    }
    const now = Date.now();
    if (typeof currentProps.simklExpiresAt === 'number'
      && currentProps.simklExpiresAt > now + REFRESH_SAFETY_WINDOW_MS) {
      return { newProps: currentProps, accessTokenTTL: secondsUntilExpiry(currentProps.simklExpiresAt) };
    }

    let refreshPromise = inFlightRefreshes.get(currentProps.simklRefreshToken);
    if (!refreshPromise) {
      const currentTokenSet = propsToTokenSet(currentProps);
      refreshPromise = refreshSimklToken(currentTokenSet.refreshToken, env);
      inFlightRefreshes.set(currentProps.simklRefreshToken, refreshPromise);
      void refreshPromise.finally(() => {
        if (inFlightRefreshes.get(currentProps.simklRefreshToken) === refreshPromise) {
          inFlightRefreshes.delete(currentProps.simklRefreshToken);
        }
      }).catch(() => undefined);
    }

    try {
      const refreshedTokenSet = await refreshPromise;
      const updatedProps = tokenSetToProps(refreshedTokenSet, currentProps);
      return { newProps: updatedProps, accessTokenTTL: secondsUntilExpiry(refreshedTokenSet.expiresAt) };
    } catch {
      // Never pass upstream errors through the provider response; they can contain credentials.
      throw new Error('Unable to refresh Simkl token');
    }
  };
}

export function createOAuthProvider(env: Env): OAuthProvider {
  return new OAuthProvider({
    apiHandlers: {
      [routes.sse]: SimklMCP.serveSSE(routes.sse),
      [routes.mcp]: withoutIdleMcpListener(SimklMCP.serve(routes.mcp)),
    },

    defaultHandler: authHandler as unknown as ExportedHandler,

    authorizeEndpoint: routes.authorize,
    tokenEndpoint: routes.token,
    clientRegistrationEndpoint: routes.register,
    tokenExchangeCallback: createSimklTokenExchangeCallback(env),
  });
}

const canonicalHost = 'mcp-simkl.hugojava.dev';
const publicAssets = new Set<string>([
  routes.home, routes.index, routes.catalog, '/landing.css', '/landing.mjs', '/favicon.ico', '/simkl-mcp-logo.webp', '/robots.txt', '/sitemap.xml',
]);

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { hostname, pathname } = new URL(request.url);
    if (publicAssets.has(pathname) || pathname.startsWith('/screenshots/')) {
      // Wrangler may redirect /index.html to / using its standard HTML handling.
      const asset = await env.ASSETS.fetch(request);
      const response = new Response(asset.body, asset);
      if (pathname === routes.home || pathname === routes.index || pathname === routes.catalog) {
        response.headers.set('Cache-Control', 'no-cache');
      }
      if (hostname !== canonicalHost || pathname === routes.catalog) {
        response.headers.set('X-Robots-Tag', 'noindex');
      }
      return response;
    }
    const response = await createOAuthProvider(env).fetch(request, env, ctx);
    // Preserve live MCP streams, WebSocket upgrades and OAuth responses.
    if (pathname !== routes.health) return response;
    const health = new Response(response.body, response);
    health.headers.set('X-Robots-Tag', 'noindex');
    return health;
  },
};
