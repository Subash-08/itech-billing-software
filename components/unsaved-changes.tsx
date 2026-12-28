'use client';

import {useEffect, useRef, useState} from 'react';
import {usePathname, useSearchParams} from 'next/navigation';
import {createPortal} from 'react-dom';
import {modalValues} from '@/lib/modal-values';

type Scope = {baseline: string; edited: boolean};
const scopes = new WeakMap<HTMLElement, Scope>();
const selector = '[data-unsaved-scope], [role="dialog"], form';
let showPrompt: ((action: () => void) => void) | undefined;

function scopeFor(element: Element): HTMLElement | null {
  if (element.closest('[data-unsaved-ignore]')) return null;
  return element.closest<HTMLElement>('[role="dialog"]') || element.closest<HTMLElement>('[data-unsaved-scope]') || element.closest<HTMLElement>('form');
}

function snapshot(root: HTMLElement): string {
  return modalValues(root, field => {
    if (scopeFor(field) !== root || field.closest('.search-field')) return false;
    return !(field instanceof HTMLInputElement && (['button', 'submit', 'search'].includes(field.type) ||
      (field.type === 'hidden' && !field.hasAttribute('data-unsaved-value'))));
  });
}

function dirty(root: HTMLElement): boolean {
  const record = scopes.get(root);
  return !!record?.edited && record.baseline !== snapshot(root);
}

function getRoots(root?: HTMLElement | null) {
  return root ? [root] : Array.from(document.querySelectorAll<HTMLElement>(selector));
}

export function hasUnsavedChanges(root?: HTMLElement | null) {
  return getRoots(root).some(dirty);
}

/** Reset only the saved editor; quick-add dialogs must not clear their parent invoice. */
export function markChangesSaved(root: HTMLElement | string | null) {
  const element = typeof root === 'string' ? document.querySelector<HTMLElement>(root) : root;
  if (element) scopes.set(element, {baseline: snapshot(element), edited: false});
}

export function requestDiscardChanges(action: () => void, root?: HTMLElement | null) {
  if (!hasUnsavedChanges(root)) {action(); return;}
  const proceed = () => {
    getRoots(root).forEach(element => {
      if (dirty(element)) markChangesSaved(element);
    });
    action();
  };
  if (showPrompt) showPrompt(proceed);
  else if (window.confirm('Discard unsaved changes? Choose Cancel to keep editing.')) proceed();
}

const historyKey = '__itechNavigationIndex';
function browserHistoryIndex(): number | undefined {
  return (window as Window & {navigation?: {currentEntry?: {index: number}}}).navigation?.currentEntry?.index;
}

export default function UnsavedChangesGuard() {
  const pathname = usePathname();
  const query = useSearchParams().toString();
  const [pending, setPending] = useState<(() => void) | null>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const currentEntry = useRef<{url: string; state: any; index: number} | null>(null);
  const restoring = useRef(false);
  const replaying = useRef(false);

  useEffect(() => {
    const open = (action: () => void) => {
      previousFocus.current = document.activeElement as HTMLElement | null;
      setPending(() => action);
    };
    showPrompt = open;
    const prepare = (event: Event) => {
      if (!(event.target instanceof Element)) return;
      const root = scopeFor(event.target);
      if (!root) return;
      const record = scopes.get(root);
      // Until the first actual edit, data can hydrate or reload freely.
      if (!record?.edited) scopes.set(root, {baseline: snapshot(root), edited: false});
    };
    const changed = (event: Event) => {
      if (!(event.target instanceof Element)) return;
      const root = scopeFor(event.target);
      if (!root || event.target.closest('.search-field') || (event.target instanceof HTMLInputElement && event.target.type === 'search')) return;
      const record = scopes.get(root);
      if (record) record.edited = true;
    };
    const clicked = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      // Let standard link downloads, new tabs, anchors and modified clicks work normally.
      const link = event.target.closest<HTMLAnchorElement>('a[href]');
      if (link && !replaying.current && !event.defaultPrevented && event.button === 0 && !event.ctrlKey &&
          !event.metaKey && !event.shiftKey && !event.altKey && !link.hasAttribute('download') &&
          (!link.target || link.target === '_self')) {
        const url = new URL(link.href, location.href);
        if (url.origin === location.origin && (url.pathname !== location.pathname || url.search !== location.search) && hasUnsavedChanges()) {
          event.preventDefault();
          event.stopImmediatePropagation();
          requestDiscardChanges(() => {
            replaying.current = true;
            try {link.click();} finally {replaying.current = false;}
          });
          return;
        }
      }
      const button = event.target.closest('button');
      if (button && !button.closest('[data-unsaved-ignore]')) {
        const root = scopeFor(button);
        const record = root && scopes.get(root);
        // Button-driven row additions/removals can change the form without input events.
        if (record) record.edited = true;
      }
    };
    const unload = (event: BeforeUnloadEvent) => {
      if (hasUnsavedChanges()) {event.preventDefault(); event.returnValue = '';}
    };
    const pop = (event: PopStateEvent) => {
      if (restoring.current) {restoring.current = false; event.stopImmediatePropagation(); return;}
      const previous = currentEntry.current;
      if (!previous || previous.url === location.href || !hasUnsavedChanges()) return;
      if (window.confirm('Discard unsaved changes? Choose Cancel to keep editing.')) {
        getRoots().forEach(root => {if (dirty(root)) markChangesSaved(root);});
        return;
      }
      event.stopImmediatePropagation();
      const destination = browserHistoryIndex() ?? event.state?.[historyKey];
      if (Number.isInteger(destination) && destination !== previous.index) {
        restoring.current = true;
        history.go(previous.index - destination);
      } else {
        // An entry from before the workspace mounted has no position marker.
        history.pushState(previous.state, '', previous.url);
      }
    };
    document.addEventListener('pointerdown', prepare, true);
    document.addEventListener('focusin', prepare, true);
    document.addEventListener('keydown', prepare, true);
    document.addEventListener('beforeinput', prepare, true);
    document.addEventListener('input', changed, true);
    document.addEventListener('change', changed, true);
    document.addEventListener('click', clicked, true);
    window.addEventListener('beforeunload', unload);
    window.addEventListener('popstate', pop, true);
    return () => {
      if (showPrompt === open) showPrompt = undefined;
      document.removeEventListener('pointerdown', prepare, true);
      document.removeEventListener('focusin', prepare, true);
      document.removeEventListener('keydown', prepare, true);
      document.removeEventListener('beforeinput', prepare, true);
      document.removeEventListener('input', changed, true);
      document.removeEventListener('change', changed, true);
      document.removeEventListener('click', clicked, true);
      window.removeEventListener('beforeunload', unload);
      window.removeEventListener('popstate', pop, true);
    };
  }, []);

  useEffect(() => {
    const previous = currentEntry.current;
    const state = history.state || {};
    const browserIndex = browserHistoryIndex();
    const index = browserIndex ?? (Number.isInteger(state[historyKey]) && (previous?.url === location.href || state[historyKey] !== previous?.index) ? state[historyKey] : (previous?.index ?? -1) + 1);
    const entry = {...state, [historyKey]: index};
    if (state[historyKey] !== index) history.replaceState(entry, '', location.href);
    currentEntry.current = {url: location.href, state: entry, index};
  }, [pathname, query]);

  useEffect(() => {if (pending) keepRef.current?.focus();}, [pending]);
  if (!pending) return null;
  const keepEditing = () => {setPending(null); previousFocus.current?.focus();};
  return createPortal(
    <div className="modal-backdrop unsaved-changes-backdrop" data-unsaved-ignore onMouseDown={event => {if (event.target === event.currentTarget) keepEditing();}}>
      <div className="modal unsaved-changes-dialog" role="alertdialog" aria-modal="true" aria-labelledby="unsaved-changes-title" aria-describedby="unsaved-changes-message"
        onKeyDown={event => {
          if (event.key === 'Escape') {event.stopPropagation(); keepEditing();}
          if (event.key === 'Tab') {
            const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button');
            if (event.shiftKey && document.activeElement === buttons[0]) {event.preventDefault(); buttons[1]?.focus();}
            else if (!event.shiftKey && document.activeElement === buttons[1]) {event.preventDefault(); buttons[0]?.focus();}
          }
        }}>
        <div className="modal-head"><h2 id="unsaved-changes-title">Discard unsaved changes?</h2></div>
        <div className="form-body"><p id="unsaved-changes-message">You have changes that haven't been saved. Keep editing to save your work, or discard the changes and continue.</p></div>
        <div className="form-actions">
          <button type="button" className="btn secondary" ref={keepRef} onClick={keepEditing}>Keep editing</button>
          <button type="button" className="btn danger" onClick={() => {setPending(null); pending();}}>Discard changes</button>
        </div>
      </div>
    </div>, document.body);
}
