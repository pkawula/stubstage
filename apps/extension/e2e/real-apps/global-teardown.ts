// chrome-store: whatever happened in the run, stubstage:data and stubstage:off end as they began.
import { launch } from '../fixtures';
import { Ext, targetInfo } from './harness';

export default async function globalTeardown() {
  const info = targetInfo();
  if (info.target !== 'chrome-store' || !info.snapshot) return;
  const context = await launch('');
  try {
    await new Ext(context, info.extensionId).restore(info.snapshot);
  } finally {
    await context.close();
  }
}
