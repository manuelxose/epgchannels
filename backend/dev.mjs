import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';

// Resolve the same .js imports against TypeScript sources in development.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith('file:') &&
        (specifier.startsWith('./') || specifier.startsWith('../')) && specifier.endsWith('.js')) {
      const target = new URL(specifier.slice(0, -3) + '.ts', context.parentURL);
      if (existsSync(target)) return nextResolve(target.href, context);
    }
    return nextResolve(specifier, context);
  },
});

await import('./src/server/main.ts');
