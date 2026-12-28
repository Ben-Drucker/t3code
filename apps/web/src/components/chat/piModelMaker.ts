/** LobeHub icon file names, keyed by what identifies a model's maker in an id or name. */
const MAKERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/anthropic|claude/, "claude-color"],
  [/openai|gpt|^o[1-9]/, "openai"],
  [/gemini/, "gemini-color"],
  [/gemma|^google/, "google-color"],
  [/qwen/, "qwen-color"],
  [/deepseek/, "deepseek-color"],
  [/mistral|mixtral|codestral|devstral/, "mistral-color"],
  [/moonshot|kimi/, "kimi"],
  [/z-ai|zai|glm/, "glm"],
  [/llama|^meta/, "meta-color"],
  [/x-ai|grok/, "grok"],
  [/nvidia|nemotron/, "nvidia-color"],
  [/tencent|hunyuan/, "hunyuan-color"],
  [/amazon|nova-/, "nova-color"],
  [/minimax/, "minimax-color"],
  [/cohere|command-/, "cohere-color"],
  [/perplexity|sonar/, "perplexity-color"],
  [/microsoft|phi-/, "microsoft-color"],
  [/baidu|ernie/, "wenxin-color"],
  [/bytedance|seed-/, "bytedance-color"],
  [/stepfun/, "stepfun-color"],
  [/xiaomi|mimo/, "xiaomimimo"],
  [/ibm|granite/, "ibm"],
  [/subq|subquadratic/, "subq"],
  [/aion/, "aionlabs-color"],
  [/inclusionai|^ling-|^ring-/, "ling-color"],
  [/liquid|lfm/, "liquid"],
  [/upstage|solar/, "upstage-color"],
  [/^morph/, "morph-color"],
  [/sakana/, "sakana-color"],
  [/perceptron/, "perceptron"],
  [/reka/, "reka"],
  [/relace/, "relace"],
  [/reflection/, "reflection-color"],
  [/typesafe/, "typesafeai"],
  [/fireworks/, "fireworks-color"],
  [/dolphin|cognitivecomputations/, "dolphin"],
];

/**
 * Who made a Pi model, whichever provider serves it. The model id decides: its own name first,
 * then the vendor segments before it, then the provider (`openrouter/<vendor>/<model>`).
 */
export function piModelMaker(slug: string): string | null {
  for (const segment of slug.toLowerCase().replaceAll("~", "").split("/").toReversed()) {
    const match = MAKERS.find(([pattern]) => pattern.test(segment));
    if (match) return match[1];
  }
  return null;
}
