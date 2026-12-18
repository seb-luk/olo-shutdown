import { join } from 'node:path';
import { build, type Rolldown } from 'vite';
import { expect, it } from 'vitest';

it('builds the core without any import from Node', async () => {
  const result = (await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      rolldownOptions: {
        input: join(import.meta.dirname, 'index.ts'),
        preserveEntrySignatures: 'strict',
        // olo-logger has its own check.
        external: ['olo-logger'],
      },
    },
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];

  const [output] = Array.isArray(result) ? result : [result];
  const code = output?.output.find((chunk) => chunk.type === 'chunk')?.code ?? '';
  expect(code).toContain('createShutdown');
  expect(code).not.toMatch(/from\s*["'](node:)?(events|http|https|net|process|timers)["']/);
  expect(code).not.toMatch(/\bprocess\./);
}, 20_000);
