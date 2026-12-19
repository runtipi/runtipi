import { expect, test } from 'vitest';
import { colorizeLogs } from '../colorize-logs';

test('resets the text after a colored log level to the active theme foreground', async () => {
  const [line] = await colorizeLogs(['\x1b[34mdebug\x1b[39m > HTTP request']);

  expect(line).toContain('color:var(--log-foreground, CanvasText)');
  expect(line).toContain('&gt; HTTP request');
});
