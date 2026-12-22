// Loads Bifold's own source (packages/core/src, packages/verifier/src) under Node:
// - Bifold's TypeScript compiled to ES modules with esbuild. The Bifold packages aren't "type": "module",
//   and as CommonJS they can't require Credo's ESM-only dependencies.
// - React Native packages replaced by the Node shims in ./shims
// - every other package that Bifold's source imports resolved from this harness, so Bifold, the issuer and
//   the mediator share one copy of Credo, at the versions Bifold pins
// The harness's own TypeScript goes through tsx.
import 'reflect-metadata'
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { transformSync } from 'esbuild'
import { register as registerTsx } from 'tsx/esm/api'

// Askar keeps Bifold's wallet under the home directory: use a throwaway one
process.env.HOME = mkdtempSync(join(tmpdir(), 'bifold-e2e-'))

const here = new URL('./', import.meta.url)
const harness = new URL('./package.json', import.meta.url).href
const packagesDir = new URL('../../packages/', import.meta.url).href
const isBifoldSource = (url) =>
  !!url?.startsWith(packagesDir) && url.includes('/src/') && !url.includes('/node_modules/')

const shims = {
  '@openwallet-foundation/askar-react-native': 'askar.ts',
  '@hyperledger/anoncreds-react-native': 'anoncreds.ts',
  '@hyperledger/indy-vdr-react-native': 'indy-vdr.ts',
  '@credo-ts/react-native': 'credo-react-native.ts',
  '@bifold/react-hooks': 'react-hooks.ts',
  'react-native-config': 'react-native-config.ts',
  // Node has crypto.getRandomValues
  'react-native-get-random-values': 'empty.ts',
}

const isBare = (specifier) => !/^(\.|\/|[a-z]+:)/.test(specifier)
const isFile = (url) => existsSync(fileURLToPath(url)) && statSync(fileURLToPath(url)).isFile()

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (shims[specifier]) {
      return { url: new URL(`./shims/${shims[specifier]}`, here).href, shortCircuit: true }
    }
    if (!isBifoldSource(context.parentURL)) {
      return nextResolve(specifier, context)
    }
    if (isBare(specifier)) {
      return nextResolve(specifier, { ...context, parentURL: harness })
    }
    // Bifold imports its own files without an extension
    for (const suffix of ['', '.ts', '.tsx', '/index.ts']) {
      const url = new URL(specifier + suffix, context.parentURL)
      if (isFile(url)) return { url: url.href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (isBifoldSource(url) && /\.tsx?$/.test(url)) {
      const { code } = transformSync(readFileSync(fileURLToPath(url), 'utf8'), {
        loader: url.endsWith('.tsx') ? 'tsx' : 'ts',
        format: 'esm',
        target: 'node22',
        sourcefile: fileURLToPath(url),
        sourcemap: 'inline',
      })
      return { format: 'module', source: code, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

registerTsx()
