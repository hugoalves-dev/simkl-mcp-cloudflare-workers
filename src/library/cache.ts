import { DurableObject } from 'cloudflare:workers';
import { SimklClient } from '../api/client.js';
import { LibraryStore } from './store.js';
import { CachedLibrary } from './coordinator';
import { parseLibraryCacheTtlSeconds } from './refresh';
import { fetchInitialLibrary } from './sync.js';
import { createLibrarySyncRun, logLibrarySync } from './sync-telemetry.js';
import { refreshUserProfile, refreshUserSettings } from './profile.js';
import { normalizeSimklId } from './identity.js';
import { refreshRewatches } from './rewatches.js';
import { LibraryWriteInvalidationError } from './errors.js';
import { isRecord, MEDIA_TYPES, type LibraryInitialization, type LibraryItemRow } from './types.js';
import { SimklApiError, type RequestOptions } from '../api/client.js';
import {
  CustomListCooldownError, customListCooldownSeconds, isCustomListRoute,
  type CustomListRequestOptions, type CustomListResponse,
} from '../api/custom-lists.js';
import { encodeRpcError } from '../api/rpc-errors.js';

export interface LibraryCacheEnv {
  SIMKL_CLIENT_ID: string;
  SIMKL_API_BASE_URL?: string;
  SIMKL_LIBRARY_CACHE_TTL_SECONDS?: string;
}

/** One object per verified account, independent of MCP session lifetime. */
export class SimklLibraryCache extends DurableObject<LibraryCacheEnv> {
  private readonly store: LibraryStore;
  private readonly client: SimklClient;
  private readonly library: CachedLibrary;
  private initialization?: Promise<LibraryInitialization>;
  private queue: Promise<unknown> = Promise.resolve();
  private queuedOperations = 0;

  constructor(ctx: DurableObjectState, env: LibraryCacheEnv) {
    super(ctx, env);
    this.store = new LibraryStore(ctx.storage);
    this.client = new SimklClient({ baseUrl: env.SIMKL_API_BASE_URL || 'https://api.simkl.com', clientId: env.SIMKL_CLIENT_ID });
    this.library = new CachedLibrary({
      load: async () => this.store.loadSnapshot(),
      save: async snapshot => { this.store.saveSnapshot(snapshot); },
      saveFreshness: async freshness => { this.store.saveFreshness(freshness); },
    }, this.client, parseLibraryCacheTtlSeconds(env.SIMKL_LIBRARY_CACHE_TTL_SECONDS));
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.queue;
    this.queuedOperations++;
    const run = async () => {
      try { return await operation(); }
      finally { this.queuedOperations--; }
    };
    const result = this.queuedOperations === 1 ? run() : previous.then(run);
    this.queue = result.then(() => undefined, () => undefined);
    // enqueue is only used at the public RPC surface: Workers RPC drops error
    // classes and fields, so encode what the adapter needs to rebuild them.
    return result.catch(error => { throw encodeRpcError(error); });
  }

  ensureInitialized(accessToken: string): Promise<LibraryInitialization> {
    if (this.initialization) return this.initialization.catch(error => { throw encodeRpcError(error); });
    return this.enqueue(() => this.ensureInitializedInternal(accessToken));
  }

  private async ensureInitializedInternal(accessToken: string): Promise<LibraryInitialization> {
    const completed = this.store.getInitialization();
    if (completed) return completed;
    if (!this.initialization) {
      if (!accessToken) throw new Error('Simkl authentication required');
      this.initialization = this.initialize(accessToken).finally(() => { this.initialization = undefined; });
    }
    return this.initialization;
  }

  private async initialize(accessToken: string): Promise<LibraryInitialization> {
    // Token belongs only to this operation; never assign it to object or storage state.
    const telemetry = createLibrarySyncRun();
    try {
      const candidate = await fetchInitialLibrary(this.client, accessToken, undefined, telemetry);
      const completion = this.store.commit(candidate);
      await this.library.completeInitialization();
      logLibrarySync(telemetry, 'snapshot_committed', {
        phase: 'initial', outcome: 'saved', rows: completion.itemCount, requests: telemetry.requests,
      });
      return completion;
    } catch (error) {
      logLibrarySync(telemetry, 'sync_failed', {
        phase: 'initial', outcome: 'snapshot_uncommitted',
        reason: error instanceof Error && error.name === 'LibrarySyncLimitError'
          ? 'partition_exhausted' : 'upstream_or_validation',
        requests: telemetry.requests,
      });
      throw error;
    }
  }

  read(accessToken: string, force = false) {
    return this.enqueue(async () => {
      const initialized = this.store.getInitialization() !== null;
      await this.ensureInitializedInternal(accessToken);
      return this.readLibrary(accessToken, force && initialized);
    });
  }

  /** The only public manual-force entrypoint; queued and durable per Simkl account. */
  refreshLibrary(accessToken: string): Promise<{ status: 'refreshed' | 'suppressed'; retryAfterSeconds?: number }> {
    return this.enqueue(async () => {
      if (!accessToken) throw new Error('Simkl authentication required');
      const initialized = this.store.getInitialization() !== null;
      await this.ensureInitializedInternal(accessToken);
      if (!initialized) {
        console.info(JSON.stringify({ component: 'simkl_library_sync', event: 'manual_refresh', outcome: 'initialized' }));
        return { status: 'refreshed' };
      }
      const retryAfterSeconds = this.store.tryReserveManualRefresh(Date.now());
      if (retryAfterSeconds > 0) {
        console.info(JSON.stringify({ component: 'simkl_library_sync', event: 'manual_refresh', outcome: 'cooldown', retryAfterSeconds }));
        // Do not bypass the manual cooldown. A server-side mutation still
        // requires its normal activities check even inside that window.
        await this.readLibrary(accessToken);
        return { status: 'suppressed', retryAfterSeconds };
      }
      // The cooldown reservation is persisted *before* the upstream request,
      // including when Simkl responds with an error or the object restarts.
      console.info(JSON.stringify({ component: 'simkl_library_sync', event: 'manual_refresh', outcome: 'forced' }));
      await this.readLibrary(accessToken, true);
      return { status: 'refreshed' };
    });
  }

  private async readLibrary(accessToken: string, force = false) {
    const pending = this.store.pendingHistoryEdits();
    const items = await this.library.read(accessToken, force || pending.length > 0, pending);
    if (pending.length) this.store.savePendingHistoryEdits([]);
    return items;
  }

  invalidate() { return this.enqueue(() => this.library.invalidate()); }

  write(accessToken: string, endpoint: string, options: Omit<RequestOptions, 'token' | 'method'> & { method: 'POST' }) {
    return this.enqueue(async () => {
      const result = await this.library.write(accessToken, endpoint, options);
      if (endpoint === '/sync/history/edit-dates' || endpoint === '/sync/history/edit-memos') {
        const statuses = isRecord(result) && isRecord(result.updated) ? result.updated.statuses : undefined;
        if (!Array.isArray(statuses) || !statuses.length) return result;
        const body = isRecord(options.body) ? options.body : {};
        const editedMedia = MEDIA_TYPES.filter(type => Array.isArray(body[type]));
        const rewatchEdited = endpoint === '/sync/history/edit-dates'
          && statuses.some(row => isRecord(row) && isRecord(row.request) && row.request.rewatch_id !== undefined);
        try {
          const cachedRewatches = rewatchEdited ? this.store.loadRewatches() : undefined;
          if (cachedRewatches) this.store.invalidateRewatches();
          if (!this.store.getInitialization()) {
            // An edit does not need to seed an unused library cache.
            await this.client.request('/sync/activities', { method: 'GET', token: accessToken });
            return result;
          }
          this.store.savePendingHistoryEdits([...new Set([...this.store.pendingHistoryEdits(), ...editedMedia])]);
          await this.readLibrary(accessToken);
          if (cachedRewatches) {
            const activity = this.store.loadActivitySnapshot();
            if (activity) {
              const next = await refreshRewatches(this.client, accessToken, cachedRewatches, activity.activities, true);
              this.store.saveRewatches(next);
            }
          }
        } catch {
          // Keep the confirmed response and persisted retry intent; never replay the edit.
          return { ...(isRecord(result) ? result : {}), cache_reconciliation: 'pending' };
        }
        return result;
      }
      if (['/sync/history', '/sync/history/remove', '/scrobble/stop'].includes(endpoint)) {
        try { this.store.invalidateRewatches(); }
        catch { throw new LibraryWriteInvalidationError(); }
      }
      return result;
    });
  }

  /**
   * Custom Lists do not touch the library snapshot. Writes share this account's
   * queue so they run one at a time; reads skip it. Both honor a durable
   * user_limit_exceeded cooldown. No list body is cached, mirrored or polled.
   */
  customListRequest(accessToken: string, path: string, options: CustomListRequestOptions): Promise<CustomListResponse> {
    if (!accessToken) return Promise.reject(new Error('Simkl authentication required'));
    if (!isCustomListRoute(path, options.method)) return Promise.reject(new Error('Unsupported Simkl custom list route'));
    const run = async (): Promise<CustomListResponse> => {
      const now = Date.now();
      const until = this.store.loadCustomListCooldown();
      if (until > now) throw new CustomListCooldownError(Math.ceil((until - now) / 1000));
      try {
        return await this.client.requestWithMetadata(path, {
          method: options.method,
          token: accessToken,
          ...(options.query ? { query: options.query } : {}),
          ...(options.body !== undefined ? { body: options.body } : {}),
          // A list write is never replayed: 400 rate_limit means "try again in a minute".
          ...(options.method === 'GET' ? {} : { rateLimitRetry: false }),
        });
      } catch (error) {
        if (error instanceof SimklApiError && error.statusCode === 429 && error.upstreamCode === 'user_limit_exceeded') {
          const seconds = customListCooldownSeconds(error.headers.retryAfter, now);
          this.store.saveCustomListCooldown(now + seconds * 1000);
          console.info(JSON.stringify({ component: 'simkl_custom_lists', event: 'quota_cooldown', seconds }));
        }
        throw error;
      }
    };
    const result = options.method === 'GET' ? run() : this.enqueue(run);
    return result.catch(error => { throw encodeRpcError(error); });
  }

  /** All callers share the existing /sync/activities throttle and this DO queue. */
  readRewatches(accessToken: string) {
    return this.enqueue(async () => {
      if (!accessToken) throw new Error('Simkl authentication required');
      await this.ensureInitializedInternal(accessToken);
      await this.readLibrary(accessToken);
      const current = this.store.loadActivitySnapshot();
      if (!current) throw new Error('Simkl library activities unavailable');
      const previous = this.store.loadRewatches();
      const next = await refreshRewatches(this.client, accessToken, previous, current.activities);
      if (next !== previous) this.store.saveRewatches(next);
      return next.rows;
    });
  }

  readCachedProgress(accessToken: string) {
    return this.enqueue(async () => {
      if (!accessToken) throw new Error('Simkl authentication required');
      const snapshot = this.store.loadSnapshot();
      const ttl = parseLibraryCacheTtlSeconds(this.env.SIMKL_LIBRARY_CACHE_TTL_SECONDS) * 1000;
      const profile = this.store.loadProfile();
      return snapshot?.forceCheck === false && Date.now() - snapshot.checkedAt < ttl
        && (!profile || profile.checkedAt <= snapshot.checkedAt || profile.activities.all === snapshot.activities.all)
        ? snapshot.items : undefined;
    });
  }

  readItems(): Promise<LibraryItemRow[]> {
    return this.enqueue(async () => {
      if (!this.store.getInitialization()) throw new Error('Library cache is not initialized');
      return this.store.readItems();
    });
  }

  getStats(accessToken: string, simklUserId: string): Promise<Record<string, unknown>> {
    const userId = normalizeSimklId(simklUserId);
    if (!accessToken) return Promise.reject(new Error('Simkl authentication required'));
    if (!userId) return Promise.reject(new Error('Invalid verified Simkl account ID'));
    return this.enqueue(() => this.library.withExclusive(async () => {
      const previous = this.store.loadProfile();
      const librarySnapshot = this.store.loadActivitySnapshot();
      const result = await refreshUserProfile(this.client, accessToken, userId, previous, librarySnapshot, {
        ttlSeconds: parseLibraryCacheTtlSeconds(this.env.SIMKL_LIBRARY_CACHE_TTL_SECONDS),
        now: Date.now(),
      });
      if (JSON.stringify(previous) !== JSON.stringify(result.snapshot)) this.store.saveProfile(result.snapshot);
      return result.stats;
    }));
  }
  
  /** Reuses the persisted per-account profile without reading the user's statistics. */
  getSettings(accessToken: string): Promise<Record<string, unknown>> {
    if (!accessToken) return Promise.reject(new Error('Simkl authentication required'));
    return this.enqueue(() => this.library.withExclusive(async () => {
      const previous = this.store.loadProfile();
      const result = await refreshUserSettings(this.client, accessToken, previous, this.store.loadActivitySnapshot(), {
        ttlSeconds: parseLibraryCacheTtlSeconds(this.env.SIMKL_LIBRARY_CACHE_TTL_SECONDS),
        now: Date.now(),
      });
      if (JSON.stringify(previous) !== JSON.stringify(result.snapshot)) this.store.saveProfile(result.snapshot);
      // Cloudflare correlates these credential-free events using $metadata.traceId.
      console.info(JSON.stringify({
        component: 'simkl_user_profile',
        event: result.settingsRefreshed ? 'settings_refreshed' : 'settings_cache_hit',
        activitySource: result.activitySource,
      }));
      return result.settings;
    }));
  }

  /** A pro_required upstream response invalidates settings, not the persisted session/library. */
  invalidateSettings(accessToken: string): Promise<void> {
    if (!accessToken) return Promise.reject(new Error('Simkl authentication required'));
    return this.enqueue(() => this.library.withExclusive(async () => {
      const previous = this.store.loadProfile();
      if (!previous?.settings) return;
      const { settings: _settings, settingsActivity: _settingsActivity, ...snapshot } = previous;
      this.store.saveProfile(snapshot);
      console.info(JSON.stringify({ component: 'simkl_user_profile', event: 'settings_invalidated', reason: 'pro_required' }));
    }));
  }

}
