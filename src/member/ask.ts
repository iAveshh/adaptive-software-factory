// Questions on the member's terminal.
import { createInterface } from 'node:readline/promises';

/** Ctrl-C (or the end of input) at a question. */
export class Stopped extends Error {}

/** One line of the member's answer, trimmed; undefined when there is no terminal to ask on. */
export async function askLine(question: string): Promise<string | undefined> {
  if (!process.stdin.isTTY) return undefined;
  const line = createInterface({ input: process.stdin, output: process.stdout });
  // Without a listener, Ctrl-C only pauses the input and the question is never answered.
  const left = new AbortController();
  line.once('SIGINT', () => left.abort());
  line.once('close', () => left.abort());
  try {
    return (await line.question(question, { signal: left.signal })).trim();
  } catch (e) {
    if (!left.signal.aborted) throw e;
    process.stdout.write('\n');
    throw new Stopped();
  } finally {
    line.close();
  }
}

/** A yes/no question whose answer is no unless it is yes. */
export async function askTerminal(question: string): Promise<boolean | undefined> {
  const answer = await askLine(question);
  return answer === undefined ? undefined : /^y(es)?$/i.test(answer);
}
