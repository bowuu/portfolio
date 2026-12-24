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
  __popModalHistory?: (id: string, options?: { replaceForNavigation?: boolean }) => void;
  __registerEscapeFallback?: (handler: () => boolean) => void;
  __openSection?: (id: string, scroll?: boolean) => void;
  __lockScrollSpy?: (ms?: number) => void;
  __triggerCadCentrifuge?: () => void;
  __toggleCadGrid?: () => void;
  __toggleCadSlicer?: () => void;
  __toggleLabExtras?: () => void;
  __ensureEasterEggs?: () => Promise<void>;
  __visitorInfoPromise?: Promise<import('./lib/colo').VisitorInfoResponse | null> | undefined;
}

declare module 'occt-import-js' {
  export interface OcctOptions {
    locateFile?: (path: string, prefix?: string) => string;
  }
  export interface OcctMeshResult {
    success?: boolean;
    meshes?: Array<{
      name?: string;
      attributes?: {
        position?: { array: ArrayLike<number> };
        normal?: { array: ArrayLike<number> };
      };
      index?: { array: ArrayLike<number> };
    }>;
  }
  export interface OcctInstance {
    ReadStepFile(buffer: Uint8Array, params?: unknown): OcctMeshResult;
    ReadIgesFile(buffer: Uint8Array, params?: unknown): OcctMeshResult;
    ReadBrepFile(buffer: Uint8Array, params?: unknown): OcctMeshResult;
  }
  export default function initOcctImport(options?: OcctOptions): Promise<OcctInstance>;
}
