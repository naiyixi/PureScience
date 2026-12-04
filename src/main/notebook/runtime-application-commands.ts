import type { NotebookLanguage } from '../../shared/notebook'
import type {
  ImportLockRequest,
  ImportLockResult,
  NamedEnvironmentRequest,
  NamedEnvironmentResult
} from '../../shared/notebook-env'
import type {
  DiscoveredInterpreter,
  EnvPackage,
  RuntimeEnablement,
  RuntimePackageMutation,
  RuntimeSelection,
  RuntimeSurvey,
  RuntimeUsage
} from '../../shared/notebook-runtime'
import {
  defineApplicationCommand,
  defineApplicationCommandGroup,
  type ApplicationCommandInstallation,
  type ApplicationCommandRegistrar
} from '../application-command-router'
import type { CallerContext } from '../caller-context'
import type {
  EnvironmentLockExportRequest,
  EnvironmentLockExportResult,
  ExplicitLockAssessment
} from './environment-lock-export'
import type { InstallResult } from './package-manager'
import type { RuntimeSelectionWorkflows } from './runtime-selection-workflows'

type RuntimeLanguageRequest = Readonly<{ language: NotebookLanguage }>
type RuntimeEnvironmentRequest = Readonly<{ language: NotebookLanguage; envId: string }>
type RuntimeSelectionRequest = Readonly<{
  language: NotebookLanguage
  selection: RuntimeSelection | null
}>
type RuntimeEnvironmentEnablementRequest = Readonly<{
  language: NotebookLanguage
  envId: string
  enabled: boolean
  force?: boolean
}>
type RuntimeInstallAuthorizationRequest = Readonly<{
  language: NotebookLanguage
  envId: string
  authorized: boolean
}>
type RuntimeInterpreterRequest = Readonly<{ language: NotebookLanguage; path: string }>
// A7 lock import: the whole request travels as one argument, matching the renderer channel shape.
type RuntimeImportLockRequest = Readonly<ImportLockRequest>
// Audit P0-8: list/remove named environments — one narrow request object, like the import above.
type RuntimeNamedEnvironmentRequest = Readonly<NamedEnvironmentRequest>
// IC13: install/remove packages in the environment a dialog belongs to — same one-object shape.
type RuntimePackageMutationRequest = Readonly<RuntimePackageMutation>

const runtimeApplicationCommands = Object.freeze({
  survey: defineApplicationCommand<'runtime:survey', readonly [], RuntimeSurvey[]>(
    'runtime:survey'
  ),
  listEnvironments: defineApplicationCommand<
    'runtime:list-environments',
    readonly [],
    Readonly<{ python: DiscoveredInterpreter[]; r: DiscoveredInterpreter[] }>
  >('runtime:list-environments'),
  listPackages: defineApplicationCommand<
    'runtime:list-packages',
    readonly [request: RuntimeEnvironmentRequest],
    EnvPackage[]
  >('runtime:list-packages'),
  listPackageCounts: defineApplicationCommand<
    'runtime:list-package-counts',
    readonly [request: RuntimeLanguageRequest],
    Record<string, number | null>
  >('runtime:list-package-counts'),
  setSelection: defineApplicationCommand<
    'runtime:set-selection',
    readonly [request: RuntimeSelectionRequest],
    RuntimeSurvey
  >('runtime:set-selection'),
  getEnablement: defineApplicationCommand<
    'runtime:get-enablement',
    readonly [request: RuntimeLanguageRequest],
    RuntimeEnablement
  >('runtime:get-enablement'),
  describeUsage: defineApplicationCommand<
    'runtime:describe-usage',
    readonly [request: RuntimeEnvironmentRequest],
    RuntimeUsage
  >('runtime:describe-usage'),
  setEnvironmentEnabled: defineApplicationCommand<
    'runtime:set-environment-enabled',
    readonly [request: RuntimeEnvironmentEnablementRequest],
    RuntimeEnablement
  >('runtime:set-environment-enabled'),
  setInstallAuthorized: defineApplicationCommand<
    'runtime:set-install-authorized',
    readonly [request: RuntimeInstallAuthorizationRequest],
    RuntimeEnablement
  >('runtime:set-install-authorized'),
  pickInterpreter: defineApplicationCommand<'runtime:pick-interpreter', readonly [], string | null>(
    'runtime:pick-interpreter'
  ),
  registerInterpreter: defineApplicationCommand<
    'runtime:register-interpreter',
    readonly [request: RuntimeInterpreterRequest],
    string[]
  >('runtime:register-interpreter'),
  unregisterInterpreter: defineApplicationCommand<
    'runtime:unregister-interpreter',
    readonly [request: RuntimeInterpreterRequest],
    string[]
  >('runtime:unregister-interpreter'),
  // A7: materialize a named env from an external @EXPLICIT lock. Local-only (it writes the runtime
  // root), and the result is the discriminated union the window renders.
  importLock: defineApplicationCommand<
    'runtime:import-lock',
    readonly [request: RuntimeImportLockRequest],
    ImportLockResult
  >('runtime:import-lock'),
  // P8: the rebuildable @EXPLICIT lock for one installed environment. Local-only: it reads THIS machine's
  // runtime root and the package cache it is answering about.
  exportLock: defineApplicationCommand<
    'runtime:export-lock',
    readonly [request: EnvironmentLockExportRequest],
    EnvironmentLockExportResult
  >('runtime:export-lock'),
  // P8: the pre-flight an import dialog runs on a pasted lock — how many tarballs are already here, which
  // ones are not, and whether a machine with no network could still rebuild from it. Read-only.
  assessLock: defineApplicationCommand<
    'runtime:assess-lock',
    readonly [request: { lockText: string }],
    ExplicitLockAssessment
  >('runtime:assess-lock'),
  // Audit P0-8: the named environments a notebook can select, and removal of one. Local-only for the
  // same reason as the import: it reads and writes THIS machine's runtime root.
  manageNamedEnvironments: defineApplicationCommand<
    'runtime:manage-named-environments',
    readonly [request: RuntimeNamedEnvironmentRequest],
    NamedEnvironmentResult
  >('runtime:manage-named-environments'),
  // IC13: install/remove packages in one discovered environment from the Settings "Packages" dialog.
  // Local-only (it writes THIS machine's runtime root) and it runs through the SAME package admission
  // as the agent's manage_packages — the per-environment install authorization, the disabled-runtime
  // refusals, the external-environment limits and the per-env mutation lock all apply, and their named
  // refusals are returned verbatim for the dialog to show.
  managePackages: defineApplicationCommand<
    'runtime:manage-packages',
    readonly [request: RuntimePackageMutationRequest],
    InstallResult
  >('runtime:manage-packages')
})

const runtimeApplicationCommandGroup = defineApplicationCommandGroup('runtime', [
  runtimeApplicationCommands.describeUsage,
  // The catalog lists the runtime group in channel order, so the group itself has to be built in that order:
  // the pair sits between `describe-usage` and `get-enablement` because that is where the channel sorts.
  runtimeApplicationCommands.exportLock,
  runtimeApplicationCommands.assessLock,
  runtimeApplicationCommands.getEnablement,
  runtimeApplicationCommands.importLock,
  runtimeApplicationCommands.listEnvironments,
  runtimeApplicationCommands.listPackageCounts,
  runtimeApplicationCommands.listPackages,
  runtimeApplicationCommands.manageNamedEnvironments,
  runtimeApplicationCommands.managePackages,
  runtimeApplicationCommands.pickInterpreter,
  runtimeApplicationCommands.registerInterpreter,
  runtimeApplicationCommands.setEnvironmentEnabled,
  runtimeApplicationCommands.setInstallAuthorized,
  runtimeApplicationCommands.setSelection,
  runtimeApplicationCommands.survey,
  runtimeApplicationCommands.unregisterInterpreter
] as const)

type RuntimeApplicationCommandDependencies = Readonly<{
  workflows: RuntimeSelectionWorkflows
  pickInterpreter: () => Promise<string | null>
}>

const requireLocalCaller = (context: CallerContext): void => {
  if (context.location !== 'local') {
    throw new Error('Runtime command is only available to local callers.')
  }
}

const registerRuntimeApplicationCommands = (
  registrar: ApplicationCommandRegistrar,
  dependencies: RuntimeApplicationCommandDependencies
): ApplicationCommandInstallation => {
  const scope = registrar.createScope()

  try {
    scope.registerGroup(runtimeApplicationCommandGroup, {
      'runtime:survey': () => dependencies.workflows.survey(),
      'runtime:list-environments': () => dependencies.workflows.listEnvironments(),
      'runtime:list-packages': (invocation) =>
        dependencies.workflows.listPackages(invocation.args[0]),
      'runtime:list-package-counts': (invocation) =>
        dependencies.workflows.listPackageCounts(invocation.args[0]),
      'runtime:set-selection': (invocation) => {
        requireLocalCaller(invocation.callerContext)
        return dependencies.workflows.setSelection(invocation.args[0])
      },
      'runtime:get-enablement': (invocation) =>
        dependencies.workflows.getEnablement(invocation.args[0]),
      'runtime:describe-usage': (invocation) =>
        dependencies.workflows.describeUsage(invocation.args[0]),
      'runtime:set-environment-enabled': (invocation) => {
        requireLocalCaller(invocation.callerContext)
        return dependencies.workflows.setEnvironmentEnabled(invocation.args[0])
      },
      'runtime:set-install-authorized': (invocation) => {
        requireLocalCaller(invocation.callerContext)
        return dependencies.workflows.setInstallAuthorized(invocation.args[0])
      },
      'runtime:pick-interpreter': async ({ callerContext }) => {
        requireLocalCaller(callerContext)
        try {
          return await dependencies.pickInterpreter()
        } catch (error) {
          console.error('[runtime-commands] pick-interpreter failed', error)
          return null
        }
      },
      'runtime:register-interpreter': (invocation) => {
        requireLocalCaller(invocation.callerContext)
        return dependencies.workflows.register(invocation.args[0])
      },
      'runtime:unregister-interpreter': (invocation) => {
        requireLocalCaller(invocation.callerContext)
        return dependencies.workflows.unregister(invocation.args[0])
      },
      'runtime:import-lock': (invocation) => {
        requireLocalCaller(invocation.callerContext)
        return dependencies.workflows.importLock(invocation.args[0])
      },
      'runtime:export-lock': (invocation) => {
        requireLocalCaller(invocation.callerContext)
        return dependencies.workflows.exportLock(invocation.args[0])
      },
      'runtime:assess-lock': (invocation) => {
        requireLocalCaller(invocation.callerContext)
        return dependencies.workflows.assessLock(invocation.args[0])
      },
      'runtime:manage-named-environments': (invocation) => {
        requireLocalCaller(invocation.callerContext)
        return dependencies.workflows.manageNamedEnvironments(invocation.args[0])
      },
      'runtime:manage-packages': (invocation) => {
        requireLocalCaller(invocation.callerContext)
        return dependencies.workflows.managePackages(invocation.args[0])
      }
    })
    return scope.complete()
  } catch (error) {
    scope.rollback()
    throw error
  }
}

export {
  registerRuntimeApplicationCommands,
  runtimeApplicationCommandGroup,
  runtimeApplicationCommands
}
export type { RuntimeApplicationCommandDependencies }
