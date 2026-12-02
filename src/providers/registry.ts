import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expandHome } from '../utils/fs.js';
import { ClaudeProvider } from './claude.js';
import { CodexProvider } from './codex.js';
import { OpenCodeProvider } from './opencode.js';
import type { SessionProvider } from './types.js';

export interface RegisteredProvider {
  provider: SessionProvider;
  isCustom: boolean;
}

function isValidProvider(candidate: unknown): candidate is SessionProvider {
  if (typeof candidate !== 'object' || candidate === null) return false;
  const p = candidate as Record<string, unknown>;
  return (
    typeof p.id === 'string' &&
    p.id.trim().length > 0 &&
    typeof p.displayName === 'string' &&
    typeof p.getDefaultPaths === 'function' &&
    typeof p.isAvailable === 'function' &&
    typeof p.collect === 'function'
  );
}

export class ProviderRegistry {
  private readonly providers = new Map<string, RegisteredProvider>();

  register(provider: SessionProvider, isCustom = false): void {
    this.providers.set(provider.id, { provider, isCustom });
  }

  get(id: string): SessionProvider | undefined {
    return this.providers.get(id)?.provider;
  }

  list(): RegisteredProvider[] {
    return [...this.providers.values()];
  }

  async loadCustomProviders(
    pluginPaths: string[],
    baseDir: string = process.cwd(),
  ): Promise<string[]> {
    const warnings: string[] = [];

    for (const rawPath of pluginPaths) {
      const resolved = path.resolve(baseDir, expandHome(rawPath));
      try {
        const mod = (await import(pathToFileURL(resolved).href)) as Record<
          string,
          unknown
        >;
        let candidate: unknown = mod.provider ?? mod.default;
        if (typeof mod.createProvider === 'function') {
          candidate = await (mod.createProvider as () => unknown)();
        } else if (typeof candidate === 'function') {
          candidate = await (candidate as () => unknown)();
        }

        if (!isValidProvider(candidate)) {
          warnings.push(
            `Custom provider "${rawPath}" does not export a valid SessionProvider.`,
          );
          continue;
        }
        this.register(candidate, true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        warnings.push(`Failed to load custom provider "${rawPath}": ${msg}`);
      }
    }

    return warnings;
  }
}

export function createDefaultRegistry(): ProviderRegistry {
  const registry = new ProviderRegistry();
  registry.register(new OpenCodeProvider(), false);
  registry.register(new ClaudeProvider(), false);
  registry.register(new CodexProvider(), false);
  return registry;
}
