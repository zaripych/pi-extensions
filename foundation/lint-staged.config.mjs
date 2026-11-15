const allJs = '*.(js|ts|mjs|mts|tsx)'

export default {
  [`!(${allJs}|package.json)`]: 'prettier --write -u',
  [allJs]: [
    'oxlint --fix --no-error-on-unmatched-pattern',
    'prettier --write -u',
    () => 'pnpm run typecheck',
  ],
  'package.json': ['sort-package-json', 'prettier --write -u'],
}
