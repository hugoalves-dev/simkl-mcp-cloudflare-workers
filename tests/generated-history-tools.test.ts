import { describe, expect, test } from 'bun:test';
import { registerTools } from '../generated/tools';

describe('generated history request schemas', () => {
  test('exposes typed rewatch fields on history and distinct removal items', () => {
    const tools = new Map<string, any>();
    registerTools({ registerTool(name: string, definition: any) { tools.set(name, definition); } } as any, {}, () => undefined);

    const history = tools.get('simkl_mark_watched').inputSchema;
    const movie = history.movies.unwrap().element;
    // The current OpenAPI contract makes ids optional (title/year fallback) and no
    // longer declares a rewatch_id minimum; simkl_*_rewatch tools still require > 0.
    expect(movie.safeParse({ title: 'Heat', year: 1995 }).success).toBe(true);
    expect(movie.shape.is_rewatch.parse(true)).toBe(true);
    expect(movie.shape.rewatch_id.safeParse(2).success).toBe(true);
    expect(movie.shape.rewatch_id.safeParse(1.5).success).toBe(false);
    expect(movie.shape.rewatch_status.safeParse('closed').success).toBe(true);
    expect(movie.shape.rewatch_status.safeParse('ignored').success).toBe(false);
    for (const key of ['shows', 'anime']) {
      const item = history[key].unwrap().element;
      expect(item.shape.is_rewatch.safeParse(false).success).toBe(true);
      expect(item.shape.rewatch_id.safeParse(2).success).toBe(true);
      expect(item.shape.rewatch_status.safeParse('active').success).toBe(true);
    }
    expect(history.movies).toBeDefined();
    expect(history.shows).toBeDefined();
    expect(history.anime).toBeDefined();
    expect(history.episodes).toBeDefined();
    expect(history.episode).toBeDefined();

    const removal = tools.get('simkl_remove_from_history').inputSchema;
    const removalMovie = removal.movies.unwrap().element;
    expect(removalMovie.shape.rewatch_id.parse(42)).toBe(42);
    expect(removalMovie.safeParse({ ids: { simkl: 1 }, rewatch_id: 'x' }).success).toBe(false);
  });

  test('does not expose rewatch opt-in on start or pause scrobble tools', () => {
    const tools = new Map<string, any>();
    registerTools({ registerTool(name: string, definition: any) { tools.set(name, definition); } } as any, {}, () => undefined);
    expect(tools.get('simkl_start_watching').inputSchema.allow_rewatch).toBeUndefined();
    expect(tools.get('simkl_pause_watching').inputSchema.allow_rewatch).toBeUndefined();
  });

  test('start and pause requests never forward rewatch opt-in', async () => {
    const tools = new Map<string, { definition: any; handler: (args: any) => Promise<any> }>();
    const writes: Array<{ path: string; options: any }> = [];
    registerTools({ registerTool(name: string, definition: any, handler: (args: any) => Promise<any>) { tools.set(name, { definition, handler }); } } as any, {}, () => 'token', {
      write: async (path, options) => { writes.push({ path, options }); return { movie: { title: 'Example' } }; },
    });
    const body = { progress: 20, movie: { title: 'Example' } };
    await tools.get('simkl_start_watching')!.handler({ body });
    await tools.get('simkl_pause_watching')!.handler({ body });
    expect(writes.map(write => write.path)).toEqual(['/scrobble/start', '/scrobble/pause']);
    expect(writes.some(write => write.options.query?.allow_rewatch !== undefined)).toBe(false);
  });
});

test('history add and remove use POST and preserve the legacy episode argument', async () => {
  const tools = new Map<string, (args: any) => Promise<any>>();
  const requests: unknown[] = [];
  registerTools({ registerTool(name: string, _: any, run: any) { tools.set(name, run); } } as any, {
    request: async (path: string, options: unknown) => { requests.push([path, options]); return {}; },
  }, () => 'token');
  const episode = { ids: { simkl: 12 } };
  await tools.get('simkl_mark_watched')!({ episode });
  await tools.get('simkl_remove_from_history')!({ episode });
  expect(requests).toEqual(['/sync/history', '/sync/history/remove'].map(path => [
    path, expect.objectContaining({ method: 'POST', body: { episodes: [episode] } }),
  ]));
});

test('generated history schemas advertise and accept episode-level IDs and TMDB numbering', () => {
  const tools = new Map<string, any>();
  registerTools({ registerTool(name: string, config: any) { tools.set(name, config); } } as any, {} as any, () => undefined);
  for (const name of ['simkl_mark_watched', 'simkl_remove_from_history']) {
    const schema = z.object(tools.get(name).inputSchema);
    expect(schema.safeParse({ episodes: [{ ids: { tmdb: 62086 } }] }).success).toBe(true);
    expect(schema.safeParse({ shows: [{ ids: { simkl: 5 }, use_tmdb_seasons: true, episodes: [{ ids: { tvdb: 123 } }] }] }).success).toBe(true);
    expect(tools.get(name).inputSchema.shows.unwrap().element.shape.use_tmdb_seasons).toBeDefined();
  }
});
