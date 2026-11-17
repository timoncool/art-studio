import { useEffect, useState } from "react";
import { api, type ConsentId, type Privacy } from "./api";

const CHANGED = "art:consents-changed";

/** What leaves the computer and the consents given with "do not ask again"; read again after a change. */
export function usePrivacy(): { privacy: Privacy | null; error: string | null } {
  const [privacy, setPrivacy] = useState<Privacy | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => api.privacy().then((p) => { if (alive) { setPrivacy(p); setError(null); } }, (e: Error) => { if (alive) setError(e.message); });
    void load();
    window.addEventListener(CHANGED, load);
    return () => { alive = false; window.removeEventListener(CHANGED, load); };
  }, []);
  return { privacy, error };
}

/** Whether a consent was given; one that cannot be read is not given, so the question is asked. */
export function useConsent(id: ConsentId): { given: boolean; loading: boolean } {
  const { privacy, error } = usePrivacy();
  return { given: privacy?.consents.find((c) => c.id === id)?.given ?? false, loading: !privacy && !error };
}

export async function setConsent(id: ConsentId, given: boolean): Promise<void> {
  await api.setConsent(id, given);
  window.dispatchEvent(new Event(CHANGED));
}
