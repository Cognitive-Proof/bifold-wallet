// The Digital Bazaar libraries have no types: what this module uses of them.
type Suite = { readonly name: string }
type JsonObject = Record<string, unknown>

declare module '@digitalbazaar/credentials-context' {
  export const named: Map<string, { id: string; context: unknown }>
}
declare module '@digitalbazaar/data-integrity-context' {
  export const contexts: Map<string, unknown>
}
declare module '@digitalbazaar/multikey-context' {
  export const contexts: Map<string, unknown>
}
declare module '@digitalbazaar/data-integrity' {
  export class DataIntegrityProof {
    public constructor(options: { signer?: unknown; cryptosuite: Suite })
  }
}
declare module '@digitalbazaar/ecdsa-sd-2023-cryptosuite' {
  export function createDiscloseCryptosuite(options: { selectivePointers: string[] }): Suite
  export function createVerifyCryptosuite(): Suite
  export function createSignCryptosuite(options: { mandatoryPointers: string[] }): Suite
}
declare module '@digitalbazaar/ecdsa-rdfc-2019-cryptosuite' {
  export const cryptosuite: Suite
}
declare module '@digitalbazaar/eddsa-rdfc-2022-cryptosuite' {
  export const cryptosuite: Suite
}
declare module 'jsonld-signatures' {
  type Options = { suite: unknown; purpose: unknown; documentLoader: unknown }
  const jsigs: {
    sign(document: JsonObject, options: Options): Promise<unknown>
    derive(document: JsonObject, options: Options): Promise<unknown>
    verify(document: JsonObject, options: Options): Promise<{ verified: boolean; error?: unknown }>
    purposes: {
      AssertionProofPurpose: new () => unknown
      AuthenticationProofPurpose: new (options: { challenge: string; domain: string }) => unknown
    }
  }
  export default jsigs
}
