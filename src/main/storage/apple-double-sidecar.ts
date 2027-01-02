import { open } from 'node:fs/promises'

// AppleDouble containers start with this magic; the resource-fork header then spells "Mac OS X".
const APPLE_DOUBLE_MAGIC = Buffer.from([0x00, 0x05, 0x16, 0x07])

// True for a macOS AppleDouble sidecar (`._name`) — the file that mirrors a sibling's xattrs and
// resource fork on volumes that have no native place for them (exFAT, SMB, FAT). Sniffed, not
// guessed from the name alone, so a real file that merely begins with `._` still migrates.
//
// Lives in its own node-builtins-only module because two sides of the move must agree on it: the copy
// plan (data-migration.ts) leaves these sidecars out, and the commit-time inventory (migration-marker.ts)
// must therefore leave them out of the digest too. Importing either from the other would drag electron
// and the migration service into storage-root's pure getter (import cycle).
export const isAppleDoubleSidecar = async (path: string): Promise<boolean> => {
  let handle
  try {
    handle = await open(path, 'r')
    const head = Buffer.alloc(APPLE_DOUBLE_MAGIC.length)
    const { bytesRead } = await handle.read(head, 0, head.length, 0)
    return bytesRead === head.length && head.equals(APPLE_DOUBLE_MAGIC)
  } catch {
    return false
  } finally {
    await handle?.close().catch(() => undefined)
  }
}
