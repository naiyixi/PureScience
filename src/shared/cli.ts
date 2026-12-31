// Status of the `purescience` command-line launcher that the app can install into the user's PATH.
// The launcher is a tiny shim that runs the bundled CLI via the app's own Electron in Node mode, so no
// separate Node install is needed. Shared between the main-process installer and the settings UI.
export type CliLauncherStatus = {
  // Whether the shim currently exists on disk at `target`.
  installed: boolean
  // Absolute path where the shim is (or would be) written.
  target: string
  // Whether `target`'s directory is on the user's PATH, i.e. `purescience` is callable by name.
  onPath: boolean
  // A one-line follow-up shown to the user when a manual step remains (PATH not yet active, or a new
  // terminal is required on Windows after editing the user PATH). Absent when nothing more is needed.
  // Kept as the canonical English sentence (logs, non-UI callers); the settings window localizes
  // `pathHintKind` instead.
  pathHint?: string
  // Structured reason behind `pathHint` so the renderer can say it in the user's language:
  // 'added' = just written into the Windows user PATH, a new terminal is needed;
  // 'add' = the directory is not on PATH; 'add-profile' = non-Windows, add it to the shell profile.
  pathHintKind?: 'added' | 'add' | 'add-profile'
  // Directory that has to be reachable on PATH (the shim's folder), for the localized hint.
  binDir?: string
}
