import { maskUrl } from '@stubstage/core';
import { isSecretParam, JWT_PATTERN, REMOVED, safeDecode, URL_PARAM } from '@stubstage/core/har';

/** Typed text for a message: it may be copied from the browser with a secret in it. A JWT in a path shows as in the mocks. */
export const shown = (text: string): string =>
  text
    .replace(new RegExp(JWT_PATTERN, 'g'), ':jwt')
    .replace(/https?:\/\/\S+/gi, maskUrl)
    .replace(URL_PARAM, (all, sep: string, key: string) => (isSecretParam(safeDecode(key)) ? `${sep}${key}=${REMOVED}` : all));
