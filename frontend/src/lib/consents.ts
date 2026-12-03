import { useEffect, useState } from "react";
import { api, SELECTION_CHANGED, type ConsentId as ApiConsentId, type Privacy as ApiPrivacy } from "./api";
import { HUB_CHANGED } from "./studioHub";

const CHANGED = "art:consents-changed";

export const MEMORY_CONSENT = "memory_weights_to_ram";
type ConsentId = ApiConsentId | typeof MEMORY_CONSENT;
export type Privacy = Omit<ApiPrivacy, "consents"> & {
  consents: (Omit<ApiPrivacy["consents"][number], "id"> & { id: ConsentId })[];
};

export const readPrivacy: () => Promise<Privacy> = api.privacy;
const postConsent = api.setConsent as (id: ConsentId, given: boolean) => Promise<Privacy>;

/** What leaves the computer and the consents given with "do not ask again"; read again after a change. */
export function usePrivacy(): { privacy: Privacy | null; error: string | null } {
  const [privacy, setPrivacy] = useState<Privacy | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let latest = 0;
    const load = () => {
      const request = ++latest;
      return readPrivacy().then(
        (p) => { if (alive && request === latest) { setPrivacy(p); setError(null); } },
        (e: Error) => { if (alive && request === latest) { setPrivacy(null); setError(e.message); } },
      );
    };
    void load();
    const events = [CHANGED, HUB_CHANGED, SELECTION_CHANGED];
    events.forEach((name) => window.addEventListener(name, load));
    return () => { alive = false; events.forEach((name) => window.removeEventListener(name, load)); };
  }, []);
  return { privacy, error };
}

/** Whether a consent was given; one that cannot be read is not given, so the question is asked. */
export function useConsent(id: ConsentId): { given: boolean; loading: boolean } {
  const { privacy, error } = usePrivacy();
  return { given: privacy?.consents.find((c) => c.id === id)?.given ?? false, loading: !privacy && !error };
}

export async function setConsent(id: ConsentId, given: boolean): Promise<void> {
  await postConsent(id, given);
  window.dispatchEvent(new Event(CHANGED));
}
