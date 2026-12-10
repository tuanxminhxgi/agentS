import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

// Module boundaries. A later `no-restricted-imports` entry replaces the earlier one,
// so each exempted directory lists the restriction that still applies to it.
const anthropicSdk = {
  regex: '^@anthropic-ai/sdk(/|$)',
  message: 'only src/llm may import the Anthropic SDK',
};
const postgres = {
  regex: '^pg(/|$)',
  message: 'only src/db and test/helpers may import pg',
};
const restrict = (...patterns) => ({
  'no-restricted-imports': ['error', { patterns }],
});

export default defineConfig(
  globalIgnores([
    '**/node_modules/**',
    'coverage/**',
    '.claude/**',
    'logs/**',
    'tasks/**',
    'requirements/**',
  ]),
  js.configs.recommended,
  {
    files: ['src/**/*.ts', 'test/**/*.ts'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        project: './tsconfig.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  { rules: restrict(anthropicSdk, postgres) },
  { files: ['src/llm/**'], rules: restrict(postgres) },
  { files: ['src/db/**', 'test/helpers/**'], rules: restrict(anthropicSdk) },
);
