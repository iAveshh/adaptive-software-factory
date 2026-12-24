/**
 * What is opened inside a change (a stage line, a finding, a decision's details), kept above every screen so a poll or a
 * tab switch leaves it open. A key is `<kind>:<pr>:<which>`.
 */
import { createContext } from 'preact';
import { useContext, useLayoutEffect, useState } from 'preact/hooks';

export interface Opened {
  has(key: string): boolean;
  toggle(key: string): void;
}

export const OpenedContext = createContext<Opened>({ has: () => false, toggle: () => undefined });

export function useOpened(key: string): [boolean, () => void] {
  const opened = useContext(OpenedContext);
  return [opened.has(key), () => opened.toggle(key)];
}

/** The card's set of open keys; a key whose pull request `gone` names is dropped. */
export function useOpenedStore(gone: (pr: number) => boolean): Opened {
  const [keys, setKeys] = useState<ReadonlySet<string>>(new Set());
  const stale = [...keys].filter((k) => gone(Number(k.split(':')[1])));
  useLayoutEffect(() => {
    if (stale.length > 0) setKeys((now) => new Set([...now].filter((k) => !stale.includes(k))));
  }, [stale.join()]);
  return {
    has: (k) => keys.has(k),
    toggle: (k) => setKeys((now) => new Set(now.has(k) ? [...now].filter((x) => x !== k) : [...now, k])),
  };
}
