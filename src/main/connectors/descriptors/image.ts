import type { ToolContext, ToolDescriptor } from '../types'

// Image generation as a connector tool: the descriptor declares the contract the agent sees, while the
// actual provider call and the Artifact write happen in the app runtime's local handler
// (`image/generate_image` in ConnectorService.localToolHandlers), which has the decrypted provider key
// and the session's active turn. That mirrors `molecule/preview_molecule`: the run() below only covers
// the case where the tool is reached over a transport with no app runtime behind it.

const generateImageInput = {
  type: 'object',
  properties: {
    prompt: {
      type: 'string',
      description:
        'What the image should show. Describe subject, style, and any text that must appear; the model does not read the conversation.'
    },
    size: {
      type: 'string',
      description:
        'Provider-specific canvas size, e.g. 1024x1024 or 1536x1024. Omit for the provider default.'
    },
    count: {
      type: 'integer',
      minimum: 1,
      maximum: 4,
      description: 'How many images to generate (1–4). Each becomes its own Artifact.'
    },
    filename: {
      type: 'string',
      description:
        'Base name for the saved Artifact (no extension). Reusing the same base name on a later run creates a new Version of the same Artifact, which is what makes before/after comparison possible.'
    }
  },
  required: ['prompt']
} as const

const IMAGE_TOOLS: ToolDescriptor[] = [
  {
    id: 'generate_image',
    connector: 'image',
    description:
      'Generate an image from a text prompt and save it as an Artifact in the current turn. Reuse the same filename to produce a comparable new Version of an existing image.',
    input: generateImageInput,
    required: ['prompt'],
    returns:
      '{ images: [{ artifact_id, filename, mime_type }], model?, revised_prompt? } — one entry per generated image.',
    example:
      "await host.mcp('image/generate_image', { prompt: 'a watercolor mitochondrion, cross-section', size: '1024x1024', filename: 'mitochondrion' })",
    run: async (_context: ToolContext, _args: Record<string, unknown>) => {
      throw new Error(
        'generate_image needs the app runtime (provider credentials and an active turn to attach the Artifact to) and is not available over this transport.'
      )
    }
  }
]

export { IMAGE_TOOLS, generateImageInput }
