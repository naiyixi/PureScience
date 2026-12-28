// Benchmark-side stand-in for Electron: the real connector/knowledge modules import `storage-root.ts`,
// which asks Electron for the user's home directory at module load. The benchmark runner only needs the
// modules' pure code paths, so this shim answers the few calls they make.
module.exports = {
  app: {
    isPackaged: false,
    getPath: (name) => (name === 'home' ? process.env.HOME || '/tmp' : '/tmp')
  }
}
