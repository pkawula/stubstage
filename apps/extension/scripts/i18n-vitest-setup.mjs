// Vitest global setup: the compiled language assets are build output (not committed), so make them before the tests import them.
import { compileAll } from './i18n.mjs';

export default function setup() {
  compileAll();
}
