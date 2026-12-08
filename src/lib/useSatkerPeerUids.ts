"use client";

import { useEffect, useMemo, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { SATKER_MASTER_COLLECTION, satkerPeerUidsOf } from '@/lib/satkerMaster';
import { hasSatkerHeadLoyalisAccess } from '@/lib/payroll/roles';

interface PeerProfile {
  uid: string;
  role: string;
  satkerId?: string;
}

export interface SatkerPeers {
  /** The accounts whose records count as this account's own: its SatKer's members, or itself. */
  uids: ReadonlySet<string>;
  /** Changes when the member list does, for effect dependencies. */
  key: string;
  /** False while a Kepala SatKer Loyalis's SatKer is still being read. */
  loaded: boolean;
}

/**
 * The members of a Kepala SatKer Loyalis's Master SatKer (`SatkerMaster/{id}`),
 * whose Kegiatan SatKer and Vakasi records the account shares. Any other role,
 * or an account not in Master SatKer, gets just itself. The server checks the
 * same list (`satkerPeerUids` in src/lib/server/satkerMaster.ts).
 */
export function useSatkerPeerUids(profile: PeerProfile | null | undefined): SatkerPeers {
  const uid = profile?.uid ?? '';
  const satkerId = hasSatkerHeadLoyalisAccess(profile) ? profile?.satkerId ?? '' : '';
  const [state, setState] = useState<{ forId: string; members: string[] } | null>(null);

  useEffect(() => {
    if (!uid || !satkerId) return;
    let cancelled = false;
    getDoc(doc(db, SATKER_MASTER_COLLECTION, satkerId))
      .then((snapshot) => {
        if (cancelled) return;
        const memberUids = snapshot.data()?.memberUids;
        setState({ forId: satkerId, members: satkerPeerUidsOf(uid, { memberUids: Array.isArray(memberUids) ? memberUids : [] }) });
      })
      .catch((error) => {
        console.error('Failed to read Master SatKer:', error);
        if (!cancelled) setState({ forId: satkerId, members: [uid] });
      });
    return () => {
      cancelled = true;
    };
  }, [uid, satkerId]);

  return useMemo(() => {
    if (!satkerId) return { uids: new Set(uid ? [uid] : []), key: uid, loaded: Boolean(uid) };
    if (state?.forId !== satkerId) return { uids: new Set([uid]), key: uid, loaded: false };
    const members = [...state.members].sort();
    return { uids: new Set(members), key: members.join(','), loaded: true };
  }, [uid, satkerId, state]);
}
