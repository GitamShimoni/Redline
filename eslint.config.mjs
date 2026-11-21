import js from '@eslint/js'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['dist', 'node_modules', '*.vsix'] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    rules: {
      'no-restricted-imports': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
  {
    // The functional core and the git layer never touch VS Code
    files: ['src/core/**', 'src/git/**', 'src/review/actions.ts', 'src/review/types.ts'],
    rules: { 'no-restricted-imports': ['error', { paths: ['vscode'] }] },
  },
)
