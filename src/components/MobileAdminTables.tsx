'use client';

import { useEffect } from 'react';
import { prepareMobileAdminTable } from '@/lib/mobileAdminTables';

/** Keep labels in sync as admin tables, rows, filters and dialog contents change. */
export default function MobileAdminTables() {
  useEffect(() => {
    const media = window.matchMedia('(max-width: 767px)');
    const pending = new Set<HTMLTableElement>();
    let observer: MutationObserver | undefined;
    let frame = 0;

    const isAdminTable = (table: HTMLTableElement) =>
      !!table.closest('[data-admin-content], [role="dialog"]') && !table.parentElement?.closest('table');
    const flush = () => {
      frame = 0;
      for (const table of pending) {
        if (table.isConnected && isAdminTable(table)) prepareMobileAdminTable(table);
      }
      pending.clear();
    };
    const queue = (table: HTMLTableElement | null) => {
      if (!table || !isAdminTable(table)) return;
      pending.add(table);
      if (!frame) frame = window.requestAnimationFrame(flush);
    };
    const queueWithin = (node: Node) => {
      const element = node instanceof Element ? node : node.parentElement;
      if (!element) return;
      queue(element.closest('table'));
      for (const table of element.querySelectorAll('table')) queue(table);
    };
    const stop = () => {
      observer?.disconnect();
      observer = undefined;
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
      pending.clear();
    };
    const sync = () => {
      stop();
      if (!media.matches) return;
      document.querySelectorAll('table').forEach(queue);
      observer = new MutationObserver(records => {
        for (const record of records) {
          if (record.type === 'characterData') {
            const parent = record.target.parentElement;
            if (parent?.closest('thead')) queue(parent.closest('table'));
          } else {
            queueWithin(record.target);
            record.addedNodes.forEach(queueWithin);
          }
        }
      });
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['colspan', 'rowspan'],
      });
    };
    sync();
    media.addEventListener('change', sync);
    return () => {
      media.removeEventListener('change', sync);
      stop();
    };
  }, []);
  return null;
}
