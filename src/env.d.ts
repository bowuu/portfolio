type Runtime = import("@astrojs/cloudflare").Runtime<Env>;

declare namespace App {
  interface Locals extends Runtime {}
}

interface ImportMetaEnv {
  readonly PUBLIC_GIT_COMMIT_DATE?: string;
  readonly PUBLIC_GIT_COMMIT_HASH?: string;
  readonly PUBLIC_GIT_COMMIT_SHORT_HASH?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

interface Window {
  __pushModalHistory?: (id: string, closeFn: () => void, onEscape?: () => boolean | void) => void;
  __popModalHistory?: (id: string) => void;
  __registerEscapeFallback?: (handler: () => boolean) => void;
}

declare module 'occt-import-js' {
  export interface OcctOptions {
    locateFile?: (path: string, prefix?: string) => string;
  }
  export interface OcctInstance {
    ReadStepFile(buffer: Uint8Array, params?: unknown): any;
    ReadIgesFile(buffer: Uint8Array, params?: unknown): any;
    ReadBrepFile(buffer: Uint8Array, params?: unknown): any;
  }
  export default function initOcctImport(options?: OcctOptions): Promise<OcctInstance>;
}
