import { APP_START_ID, INSTALL_FAILED_ID, PORT_IN_USE_ID } from './e2e.js';
import { clean, PR_DESCRIPTION, withTrustedFinding, type Finding } from './findings.js';

/** The id of the finding trusted code opens when the reviewer's run changed files outside factory-work/. */
export const CHANGED_FILES_ID = 'reviewer-changed-files';
/** The three ids a failed app start can carry. */
export const START_IDS: readonly string[] = [APP_START_ID, PORT_IN_USE_ID, INSTALL_FAILED_ID];
/** The four findings only trusted code opens and closes. */
export const FACTORY_STATE_IDS: readonly string[] = [...START_IDS, CHANGED_FILES_ID];

/** The facts of one round that decide the four findings. */
export interface FactoryFacts { reviewerChangedFiles: boolean; startFinding: Finding | null }

const START_TITLES: Record<string, string> = {
  [APP_START_ID]: 'the app did not start',
  [PORT_IN_USE_ID]: "The app's port was already in use",
  [INSTALL_FAILED_ID]: 'The dependency install failed',
};
const NO_DETAILS = 'The app did not start this round. The details could not be read.';

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The open high `reviewer-changed-files`: the wording blames nobody alone (the app or the e2e command may have written the files). */
export function changedFilesFinding(): Finding {
  return {
    id: CHANGED_FILES_ID, severity: 'high', file: PR_DESCRIPTION, status: 'open',
    title: 'files outside factory-work/ changed during the review run',
    body: "Files outside factory-work/ changed during the review run (by the reviewer, or by the app or e2e command started for it). The factory discarded the changes and did not record the reviewer's findings, so this round is not green. Comment /factory to run the reviewer again; if it happens again, check whether the app writes files into the repository.",
  };
}

/**
 * The start finding of a round in which the app did not start. Only the id (one of the three start ids) and the body
 * come from `raw`; severity, file, status and title are fixed here. Never throws, never returns another field of `raw`.
 */
export function startFindingFrom(raw: unknown, secrets: string[]): Finding {
  const list: unknown[] = Array.isArray(raw) ? raw : isObject(raw) && Array.isArray(raw['findings']) ? raw['findings'] : isObject(raw) ? [raw] : [];
  const entry = list.find((e) => isObject(e) && typeof e['id'] === 'string' && START_IDS.includes(e['id']))
    ?? (isObject(raw) && !Array.isArray(raw['findings']) ? raw : undefined);
  const o = isObject(entry) ? entry : {};
  const id = typeof o['id'] === 'string' && START_IDS.includes(o['id']) ? o['id'] : APP_START_ID;
  const body = typeof o['body'] === 'string' && o['body'].trim() !== '' ? clean(o['body'], 2000, secrets) : NO_DETAILS;
  return { id, severity: 'high', file: PR_DESCRIPTION, title: START_TITLES[id]!, body, status: 'open' };
}

/** Opens or closes each of the four findings from the round's facts (`v` is not changed). */
export function applyFactoryFindings<T extends { findings: Finding[]; bodyOnly: Finding[] }>(v: T,
  o: { previous: Finding[]; facts: FactoryFacts }): T {
  const start = o.facts.startFinding;
  let out = v;
  for (const id of FACTORY_STATE_IDS) {
    const open = id === CHANGED_FILES_ID ? (o.facts.reviewerChangedFiles ? changedFilesFinding() : null) : start !== null && start.id === id ? start : null;
    out = withTrustedFinding(out, o.previous, open, id);
  }
  return out;
}

/** The facts a local run wrote into its findings file (the top-level `factory` object); null when absent or malformed. */
export function localFacts(raw: unknown, secrets: string[]): FactoryFacts | null {
  if (!isObject(raw) || !isObject(raw['factory'])) return null;
  const f = raw['factory'];
  if (typeof f['reviewerChangedFiles'] !== 'boolean') return null;
  const s = f['startFinding'];
  if (s !== null && !isObject(s)) return null;
  return { reviewerChangedFiles: f['reviewerChangedFiles'], startFinding: s === null ? null : startFindingFrom(s, secrets) };
}
