// Minimal ambient Node.js declarations for selfhost.ts / selfhost-store.ts
// so @wyckoff/api keeps @cloudflare/workers-types without global DOM/Node type conflicts.

declare const process: {
  env: Record<string, string | undefined>
  argv: string[]
  versions?: { node?: string }
  cwd(): string
}

interface ImportMeta {
  url: string
}

declare module 'node:http' {
  export interface IncomingMessage {
    url?: string
    method?: string
    headers: Record<string, string | string[] | undefined>
  }
  export interface ServerResponse {
    headersSent: boolean
    writableEnded: boolean
    on(event: string, listener: (...args: unknown[]) => void): this
    writeHead(statusCode: number, headers?: Record<string, string | string[]>): this
    write(chunk: Uint8Array | string): boolean
    end(chunk?: Uint8Array | string): this
  }
  export interface Server {
    listen(port: number, host: string, cb?: () => void): this
    close(cb?: () => void): this
  }
  export function createServer(
    listener: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
  ): Server
  const httpDefault: {
    createServer: typeof createServer
  }
  export default httpDefault
}

declare module 'node:fs' {
  export function existsSync(path: string): boolean
  export function readFileSync(path: string, encoding: 'utf-8'): string
}

declare module 'node:fs/promises' {
  export interface Stats {
    isFile(): boolean
  }
  export function stat(path: string): Promise<Stats>
  export function readFile(path: string): Promise<Uint8Array>
  export function readFile(path: string, encoding: 'utf-8'): Promise<string>
  export function mkdir(path: string, options?: { recursive?: boolean }): Promise<string | undefined>
  export function writeFile(
    path: string,
    data: string | Uint8Array,
    options?: { encoding?: string; mode?: number },
  ): Promise<void>
  export function rename(oldPath: string, newPath: string): Promise<void>
  export function copyFile(src: string, dest: string): Promise<void>
  export function unlink(path: string): Promise<void>
  const fsPromisesDefault: {
    stat: typeof stat
    readFile: typeof readFile
    mkdir: typeof mkdir
    writeFile: typeof writeFile
    rename: typeof rename
    copyFile: typeof copyFile
    unlink: typeof unlink
  }
  export default fsPromisesDefault
}

declare module 'node:path' {
  export const sep: string
  export function dirname(p: string): string
  export function resolve(...paths: string[]): string
  export function join(...paths: string[]): string
  export function extname(p: string): string
  const pathDefault: {
    sep: typeof sep
    dirname: typeof dirname
    resolve: typeof resolve
    join: typeof join
    extname: typeof extname
  }
  export default pathDefault
}

declare module 'node:stream' {
  export const Readable: {
    toWeb(stream: unknown): ReadableStream<Uint8Array>
  }
}

declare module 'node:url' {
  export function fileURLToPath(url: string | URL): string
}
