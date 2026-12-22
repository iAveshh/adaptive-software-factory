/**
 * The lowest Claude Code version that knows a model. An older one still runs it, at the wrong effort and about twice the
 * recorded cost (a mock run of `claude-sonnet-5-6` on 2.1.319), so validate-config and `factory run` stop first.
 * Source: the Claude Code changelog; 2.1.354 is the first release that lists Sonnet 5.6.
 */
const NEEDS: readonly [model: string, version: string][] = [['claude-sonnet-5-6', '2.1.354']];

/**
 * The version a model id needs, or undefined for a model not in the table (nothing is checked). Also the id with a
 * provider prefix (`anthropic/`, `us.anthropic.`), a date or `-latest`, a Bedrock or OpenRouter suffix, or OpenRouter's `5.6`.
 */
export function modelNeeds(model: string | undefined): string | undefined {
  if (model === undefined) return undefined;
  return NEEDS.find(([id]) => new RegExp(`(^|[./])${id.replace(/-(\d+)-(\d+)$/, '-$1[-.]$2')}([-@]\\d{8}|-latest)?(-v\\d+(:\\d+(:\\d+k)?)?)?(:[a-z]+)?$`).test(model))?.[1];
}
