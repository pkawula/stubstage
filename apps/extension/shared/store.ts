import type { Mock } from '@stubstage/core';

export async function readMocks(): Promise<Mock[]> {
  const { mocks } = await browser.storage.local.get<{ mocks?: Mock[] }>('mocks');
  return mocks ?? [];
}

export async function writeMocks(mocks: Mock[]): Promise<void> {
  await browser.storage.local.set({ mocks });
}
