// Unit tests must not let THIS machine's memory decide whether an unrelated suite passes.
//
// The notebook's memory admission reads the host when a user's run starts. On 2026-12-03 this box was at
// macOS pressure level 2 (`warning`) while a build and an e2e lane were running, and three
// `src/main/notebook/runtime-service.test.ts` cases that start a user run refused instead of executing —
// a green suite turning red because of how busy the laptop was. The product's own named seam is used to
// pin the reading here: `src/main/notebook/memory-pressure.ts` reads
// `PURESCIENCE_NOTEBOOK_MEMORY_PRESSURE_OVERRIDE`, and 'normal' means "no pressure".
//
// This is not a hole in the coverage: the platform readers are covered with injected readings in
// `src/main/notebook/memory-pressure.test.ts` (which passes an empty environment, so this default does
// not reach them), and the real window lane forces `warn` on purpose
// (`e2e/certification/notebook-memory-pressure.spec.ts`) to read the refusal it is about.
//
// `??=` rather than `=`: a test that wants a different level can set it before the suite reads it.
process.env.PURESCIENCE_NOTEBOOK_MEMORY_PRESSURE_OVERRIDE ??= 'normal'
