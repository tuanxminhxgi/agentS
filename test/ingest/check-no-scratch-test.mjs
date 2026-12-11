// QA check: the temporary measurement test must not ship with T-027. Delete this file together with it.
import { existsSync } from 'node:fs';
import process from 'node:process';
import { URL } from 'node:url';

const scratch = new URL('./zz-measure.test.ts', import.meta.url);

if (existsSync(scratch)) {
  process.stderr.write('FAIL: scratch file test/ingest/zz-measure.test.ts is still in the tree\n');
  process.exit(1);
}
process.stdout.write('ok: no scratch measurement test\n');
