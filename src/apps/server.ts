import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import type { z } from 'zod';
import type { ToolConfig } from '@modelcontextprotocol/ext-apps/server';
import type { McpServer, ToolCallback } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  APP_VIEWS, ARTWORK_ORIGIN, appUri, detailTools, episodeResult, episodeTools,
  genreTools, libraryTool, mediaResult, searchTool, trendingTools, writeResult, writeTools, type AppView,
} from './contract';

const discovery = new Set<string>([searchTool, ...Object.values(trendingTools), ...Object.values(genreTools)]);
const details = new Set<string>(Object.values(detailTools));
const episodes = new Set<string>(Object.values(episodeTools));
const writes = new Set<string>(Object.values(writeTools));

export function appOutputSchema(name: string) {
  if (episodes.has(name)) return episodeResult;
  if (writes.has(name)) return writeResult;
  if (discovery.has(name) || details.has(name) || name === libraryTool) return mediaResult;
  return undefined;
}

type AppInputSchema = z.ZodRawShape | z.ZodObject;
type AppOutputSchema = NonNullable<ReturnType<typeof appOutputSchema>>;

// The SDK requires structuredContent for a declared output schema, including on legacy clients.
// Standard hosts negotiate the UI extension and use the descriptor only when they support it.
export function registerSimklTool(
  server: McpServer,
  name: string,
  config: Omit<ToolConfig, 'inputSchema' | 'outputSchema'> & { inputSchema: AppInputSchema },
  handler: ToolCallback<z.ZodRawShape>,
) {
  const view = name === libraryTool ? 'library' : discovery.has(name) ? 'discovery' : undefined;
  const outputSchema = appOutputSchema(name);
  if (!view) return server.registerTool<AppOutputSchema, AppInputSchema>(name, { ...config, outputSchema }, handler);
  return registerAppTool<AppOutputSchema, AppInputSchema>(server, name, {
    ...config, outputSchema, _meta: { ...config._meta, ui: { resourceUri: appUri(view) } },
  }, handler);
}

export function registerSimklApps(server: McpServer, loadApp?: (view: AppView) => Promise<string>) {
  for (const view of APP_VIEWS) {
    const name = view === 'discovery' ? 'Simkl Discovery' : 'Simkl Library';
    const meta = { ui: { csp: { resourceDomains: [ARTWORK_ORIGIN], connectDomains: [] } } };
    registerAppResource(server, name, appUri(view), { _meta: meta }, async uri => {
      if (!loadApp) throw new Error('Simkl App bundle is unavailable');
      return { contents: [{ uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: await loadApp(view), _meta: meta }] };
    });
  }
}
