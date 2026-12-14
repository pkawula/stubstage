import tseslint from 'typescript-eslint';
import hooks from 'eslint-plugin-react-hooks';

export default tseslint.config(
  { ignores: ['**/.output/**', '**/.wxt/**', '**/node_modules/**', '**/test-results/**', '**/dist/**', '**/.astro/**', '**/.wrangler/**', '**/.cache/**'] },
  ...tseslint.configs.recommended,
  { files: ['**/*.{ts,tsx}'], plugins: { 'react-hooks': hooks }, rules: { ...hooks.configs.recommended.rules } },
);
